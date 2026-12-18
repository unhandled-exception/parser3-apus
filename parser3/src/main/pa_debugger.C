/** @file
	Parser: built-in debugger.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#include "pa_config_includes.h"
#include "pa_debugger.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#ifdef PA_WITH_DEBUGGER

#include "pa_request.h"
#include "pa_vmethod_frame.h"
#include "pa_vobject.h"
#include "pa_vhash.h"
#include "pa_varray.h"
#include "pa_vtable.h"
#include "pa_vstring.h"
#include "pa_vint.h"
#include "pa_vdouble.h"
#include "pa_vbool.h"
#include "pa_vvoid.h"
#include "pa_vfile.h"
#include "pa_vdate.h"
#include "pa_vregex.h"
#include "pa_vimage.h"
#include "pa_vxnode.h"
#include "pa_vxdoc.h"
#include "pa_vjunction.h"
#include "pa_vclass.h"
#include "pa_charsets.h"
#include "pa_sapi.h"
#include "pa_exception.h"

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <sstream>
#include <thread>
#include <unordered_map>
#include <vector>

#include <arpa/inet.h>
#include <errno.h>
#include <limits.h>
#include <netinet/in.h>
#include <pthread.h>
#include <sys/socket.h>
#include <unistd.h>

volatile const char * IDENT_PA_DEBUGGER_C="$Id: pa_debugger.C,v 1.1 2026/12/18 00:00:00 apus Exp $" IDENT_PA_DEBUGGER_H;

namespace {

const size_t MAX_MESSAGE_BYTES = 1024 * 1024;
const size_t MAX_STRING_PREVIEW = 4096;
const size_t MAX_CHILDREN = 100;
const int MAX_FRAMES = 200;

// ---------------------------------------------------------------- JSON

struct JVal {
	enum Type { NUL, BOOL, NUM, STR, ARR, OBJ } type = NUL;
	bool b = false;
	double n = 0;
	long long i = 0;
	bool is_int = false;
	std::string s;
	std::vector<JVal> arr;
	std::vector<std::pair<std::string, JVal>> obj;

	static JVal null() { return JVal(); }
	static JVal boolean(bool v) { JVal r; r.type = BOOL; r.b = v; return r; }
	static JVal number(long long v) { JVal r; r.type = NUM; r.is_int = true; r.i = v; r.n = (double)v; return r; }
	static JVal real(double v) { JVal r; r.type = NUM; r.n = v; return r; }
	static JVal string(const std::string& v) { JVal r; r.type = STR; r.s = v; return r; }
	static JVal array() { JVal r; r.type = ARR; return r; }
	static JVal object() { JVal r; r.type = OBJ; return r; }

	void add(const std::string& key, const JVal& v) { obj.emplace_back(key, v); }
	void push(const JVal& v) { arr.push_back(v); }

	const JVal* get(const std::string& key) const {
		for(const auto& p: obj)
			if(p.first == key)
				return &p.second;
		return nullptr;
	}
	const std::string* get_string(const std::string& key) const {
		const JVal* v = get(key);
		return v && v->type == STR ? &v->s : nullptr;
	}
	long long get_int(const std::string& key, long long def = 0) const {
		const JVal* v = get(key);
		if(!v || v->type != NUM) return def;
		return v->is_int ? v->i : (long long)v->n;
	}
	bool get_bool(const std::string& key, bool def = false) const {
		const JVal* v = get(key);
		return v && v->type == BOOL ? v->b : def;
	}
};

static std::string json_escape(const std::string& s) {
	std::string r;
	r.reserve(s.size() + 8);
	for(unsigned char c: s) {
		switch(c) {
			case '"': r += "\\\""; break;
			case '\\': r += "\\\\"; break;
			case '\b': r += "\\b"; break;
			case '\f': r += "\\f"; break;
			case '\n': r += "\\n"; break;
			case '\r': r += "\\r"; break;
			case '\t': r += "\\t"; break;
			default:
				if(c < 0x20) {
					char buf[8];
					pa_snprintf(buf, sizeof(buf), "\\u%04x", (unsigned)c);
					r += buf;
				} else
					r += (char)c;
		}
	}
	return r;
}

static std::string json_serialize(const JVal& v) {
	switch(v.type) {
		case JVal::NUL: return "null";
		case JVal::BOOL: return v.b ? "true" : "false";
		case JVal::NUM: {
			if(v.is_int) return std::to_string(v.i);
			char buf[64];
			pa_snprintf(buf, sizeof(buf), "%.17g", v.n);
			return buf;
		}
		case JVal::STR: return "\"" + json_escape(v.s) + "\"";
		case JVal::ARR: {
			std::string r = "[";
			for(size_t k = 0; k < v.arr.size(); k++) {
				if(k) r += ",";
				r += json_serialize(v.arr[k]);
			}
			r += "]";
			return r;
		}
		case JVal::OBJ: {
			std::string r = "{";
			for(size_t k = 0; k < v.obj.size(); k++) {
				if(k) r += ",";
				r += "\"" + json_escape(v.obj[k].first) + "\":" + json_serialize(v.obj[k].second);
			}
			r += "}";
			return r;
		}
	}
	return "null";
}

struct JParser {
	const std::string& src;
	size_t pos = 0;
	JParser(const std::string& s): src(s) {}

	void ws() {
		while(pos < src.size() && (src[pos] == ' ' || src[pos] == '\t' || src[pos] == '\r' || src[pos] == '\n'))
			pos++;
	}
	bool parse(JVal& out) {
		ws();
		if(pos >= src.size()) return false;
		char c = src[pos];
		if(c == 'n') return literal("null", JVal::null(), out);
		if(c == 't') return literal("true", JVal::boolean(true), out);
		if(c == 'f') return literal("false", JVal::boolean(false), out);
		if(c == '"') return parse_string(out);
		if(c == '[') return parse_array(out);
		if(c == '{') return parse_object(out);
		if(c == '-' || (c >= '0' && c <= '9')) return parse_number(out);
		return false;
	}
	bool literal(const char* lit, const JVal& v, JVal& out) {
		size_t n = strlen(lit);
		if(src.compare(pos, n, lit) != 0) return false;
		pos += n;
		out = v;
		return true;
	}
	static void append_utf8(std::string& out, unsigned cp) {
		if(cp <= 0x7F) out += (char)cp;
		else if(cp <= 0x7FF) {
			out += (char)(0xC0 | (cp >> 6));
			out += (char)(0x80 | (cp & 0x3F));
		} else if(cp <= 0xFFFF) {
			out += (char)(0xE0 | (cp >> 12));
			out += (char)(0x80 | ((cp >> 6) & 0x3F));
			out += (char)(0x80 | (cp & 0x3F));
		} else {
			out += (char)(0xF0 | (cp >> 18));
			out += (char)(0x80 | ((cp >> 12) & 0x3F));
			out += (char)(0x80 | ((cp >> 6) & 0x3F));
			out += (char)(0x80 | (cp & 0x3F));
		}
	}
	bool parse_string(JVal& out) {
		if(src[pos++] != '"') return false;
		std::string s;
		while(pos < src.size()) {
			unsigned char c = (unsigned char)src[pos++];
			if(c == '"') {
				out = JVal::string(s);
				return true;
			}
			if(c == '\\') {
				if(pos >= src.size()) return false;
				char e = src[pos++];
				switch(e) {
					case '"': s += '"'; break;
					case '\\': s += '\\'; break;
					case '/': s += '/'; break;
					case 'b': s += '\b'; break;
					case 'f': s += '\f'; break;
					case 'n': s += '\n'; break;
					case 'r': s += '\r'; break;
					case 't': s += '\t'; break;
					case 'u': {
						if(pos + 4 > src.size()) return false;
						unsigned cp = 0;
						for(int k = 0; k < 4; k++) {
							char h = src[pos++];
							cp <<= 4;
							if(h >= '0' && h <= '9') cp |= h - '0';
							else if(h >= 'a' && h <= 'f') cp |= h - 'a' + 10;
							else if(h >= 'A' && h <= 'F') cp |= h - 'A' + 10;
							else return false;
						}
						append_utf8(s, cp);
						break;
					}
					default: return false;
				}
			} else
				s += (char)c;
		}
		return false;
	}
	bool parse_number(JVal& out) {
		size_t start = pos;
		if(src[pos] == '-') pos++;
		bool is_double = false;
		while(pos < src.size() && src[pos] >= '0' && src[pos] <= '9') pos++;
		if(pos < src.size() && src[pos] == '.') {
			is_double = true;
			pos++;
			while(pos < src.size() && src[pos] >= '0' && src[pos] <= '9') pos++;
		}
		if(pos < src.size() && (src[pos] == 'e' || src[pos] == 'E')) {
			is_double = true;
			pos++;
			if(pos < src.size() && (src[pos] == '+' || src[pos] == '-')) pos++;
			while(pos < src.size() && src[pos] >= '0' && src[pos] <= '9') pos++;
		}
		std::string num = src.substr(start, pos - start);
		if(num.empty()) return false;
		out = JVal();
		out.type = JVal::NUM;
		if(!is_double) {
			try {
				out.i = std::stoll(num);
				out.is_int = true;
				out.n = (double)out.i;
				return true;
			} catch(...) {}
		}
		try {
			out.n = std::stod(num);
			out.type = JVal::NUM;
			out.is_int = false;
			return true;
		} catch(...) { return false; }
	}
	bool parse_array(JVal& out) {
		pos++; // [
		out = JVal::array();
		ws();
		if(pos < src.size() && src[pos] == ']') { pos++; return true; }
		while(pos < src.size()) {
			JVal v;
			if(!parse(v)) return false;
			out.arr.push_back(v);
			ws();
			if(pos < src.size() && src[pos] == ',') { pos++; continue; }
			if(pos < src.size() && src[pos] == ']') { pos++; return true; }
			return false;
		}
		return false;
	}
	bool parse_object(JVal& out) {
		pos++; // {
		out = JVal::object();
		ws();
		if(pos < src.size() && src[pos] == '}') { pos++; return true; }
		while(pos < src.size()) {
			ws();
			JVal key;
			if(!parse_string(key)) return false;
			ws();
			if(pos >= src.size() || src[pos++] != ':') return false;
			JVal val;
			if(!parse(val)) return false;
			out.obj.emplace_back(key.s, val);
			ws();
			if(pos < src.size() && src[pos] == ',') { pos++; continue; }
			if(pos < src.size() && src[pos] == '}') { pos++; return true; }
			return false;
		}
		return false;
	}
};

// ---------------------------------------------------------------- helpers

static std::string to_std(const String& s) {
	return std::string(s.cstr(), s.length());
}
static std::string to_std(const String::Body& s) {
	return std::string(s.cstr(), s.length());
}

static std::string normalize_path(const std::string& input) {
	if(input.empty()) return input;
	std::string p = input;
	for(char& c: p) if(c == '\\') c = '/';
	if(p[0] != '/') {
		char cwd[PATH_MAX];
		if(getcwd(cwd, sizeof(cwd)))
			p = std::string(cwd) + "/" + p;
	}
	std::vector<std::string> parts;
	size_t i = 0;
	while(i < p.size()) {
		while(i < p.size() && p[i] == '/') i++;
		size_t j = i;
		while(j < p.size() && p[j] != '/') j++;
		if(j > i) {
			std::string part = p.substr(i, j - i);
			if(part == ".") {}
			else if(part == "..") { if(!parts.empty()) parts.pop_back(); }
			else parts.push_back(part);
		}
		i = j;
	}
	std::string lex = "/";
	for(size_t k = 0; k < parts.size(); k++) {
		if(k) lex += "/";
		lex += parts[k];
	}
	char resolved[PATH_MAX];
	if(realpath(lex.c_str(), resolved))
		return std::string(resolved);
	return lex;
}

static bool source_line_executable(const std::string& path, int line) {
	if(line <= 0) return false;
	std::ifstream f(path.c_str(), std::ios::binary);
	if(!f) return false;
	std::string s;
	int current = 0;
	while(std::getline(f, s)) {
		current++;
		if(current == line) {
			size_t first = s.find_first_not_of(" \t\r");
			if(first == std::string::npos) return false;
			char c = s[first];
			if(c == '#' || c == '@') return false;
			return true;
		}
	}
	return false;
}

static std::string truncate_utf8(const std::string& s, size_t max_bytes, bool& truncated) {
	truncated = false;
	if(s.size() <= max_bytes) return s;
	truncated = true;
	size_t n = max_bytes;
	while(n > 0 && ((unsigned char)s[n] & 0xC0) == 0x80) n--;
	return s.substr(0, n) + "...";
}

struct ValueFormat {
	std::string type;
	std::string preview;
	bool expandable = false;
	bool truncated = false;
};

static std::string quote_preview(const std::string& s) {
	std::string r = "\"";
	for(unsigned char c: s) {
		switch(c) {
			case '\\': r += "\\\\"; break;
			case '"': r += "\\\""; break;
			case '\n': r += "\\n"; break;
			case '\r': r += "\\r"; break;
			case '\t': r += "\\t"; break;
			default:
				if(c < 0x20) {
					char buf[8];
					pa_snprintf(buf, sizeof(buf), "\\x%02x", (unsigned)c);
					r += buf;
				} else
					r += (char)c;
		}
	}
	r += "\"";
	return r;
}

static std::string utf8_string_preview(const String& s, Request& r, bool& tainted) {
	tainted = s.is_not_just_lang() || s.just_lang() == String::L_TAINTED;
	std::string bytes;
	try {
		if(r.charsets.source().isUTF8())
			bytes.assign(s.cstr(), s.length());
		else {
			String::C converted = Charset::transcode(String::C(s.cstr(), s.length()), r.charsets.source(), pa_UTF8_charset);
			bytes.assign(converted.str, converted.length);
		}
	} catch(...) {
		bytes.assign(s.cstr(), s.length());
	}
	bool truncated = false;
	std::string shown = truncate_utf8(bytes, MAX_STRING_PREVIEW, truncated);
	std::string result = quote_preview(shown);
	if(truncated) result += "...";
	if(tainted) result += " [tainted]";
	return result;
}

static int parser_depth(VMethodFrame* frame) {
	int depth = 0;
	for(VMethodFrame* f = frame; f; f = f->caller())
		if(dynamic_cast<VParserMethodFrame*>(f))
			depth++;
	return depth;
}

} // namespace

// forward
class Debugger_server;
class Debugger_thread;

struct FrameEntry {
	VMethodFrame* frame = nullptr;
	int line = 0;
	std::string file;
};

struct HandleEntry {
	enum Kind { LOCALS, SELF, GLOBALS, VALUE } kind = VALUE;
	VMethodFrame* frame = nullptr;
	Value* value = nullptr;
	VStateless_class* klass = nullptr;
	std::vector<const Value*> ancestors;
};

struct VarItem {
	std::string name;
	std::string value;
	std::string type;
	bool truncated = false;
	Value* target = nullptr;
	std::vector<const Value*> ancestors;
};

struct DebugJob {
	std::mutex m;
	std::condition_variable cv;
	bool done = false;
	std::string result;
	std::function<std::string(Debugger_thread*)> fn;
};

class Debugger_thread {
public:
	Request* request;
	int id;
	std::string name;
	Debugger_server* server;

	std::mutex m;
	std::condition_variable cv;
	bool stopped = false;
	bool pause_requested = false;
	bool arm_entry = false;
	enum StepMode { STEP_NONE, STEP_INTO, STEP_OVER, STEP_OUT } step_mode = STEP_NONE;
	VMethodFrame* step_frame = nullptr;
	int step_depth = 0;
	int step_line = 0;
	std::deque<std::shared_ptr<DebugJob>> jobs;

	// owned by parser thread, read only while stopped via jobs
	VMethodFrame* current_frame = nullptr;
	Operation::Origin current_origin;
	int current_line = 0;
	int current_col = 0;
	uint current_file_no = 0;
	std::string current_file;
	VMethodFrame* last_frame = nullptr;
	Operation::Origin last_origin;
	std::unordered_map<VMethodFrame*, Operation::Origin> call_origins;
	std::unordered_map<uint, std::string> file_paths;

	std::map<int, FrameEntry> frames;
	std::map<int, HandleEntry> handles;
	int next_frame_id = 1;
	int next_handle_id = 1;
	std::unordered_map<VMethodFrame*, int> frame_last_lines;
	std::unordered_map<VMethodFrame*, std::unordered_map<int, int>> frame_line_first_cols;

	Debugger_thread(Request* r, int aid, const std::string& aname, Debugger_server* aserver):
		request(r), id(aid), name(aname), server(aserver) {
		current_origin = Operation::Origin::create(0, 0, 0);
		last_origin = Operation::Origin::create(0, 0, 0);
	}

	std::string path_for_file(uint file_no);
	void on_origin(uint file_no, uint line, uint col);
	void begin_target();
	void stop_here(const char* reason);
	void pause_loop();

	std::string handle_job(DebugJob* job);
	std::string do_stack_trace();
	std::string do_scopes(int frame_id);
	std::string do_variables(int ref, int start, int count);
	int add_handle(const HandleEntry& h);
	std::vector<VarItem> collect_handle(HandleEntry& h);
	std::vector<VarItem> collect_locals(VMethodFrame* frame);
	std::vector<VarItem> collect_fields(Value* object, VMethodFrame* frame);
	std::vector<VarItem> collect_class(VStateless_class* cls);
	std::vector<VarItem> collect_value(Value* value, std::vector<const Value*> ancestors);
	ValueFormat format_value(Value* value, std::vector<const Value*> ancestors);
	VarItem make_item(const std::string& name, Value* value, std::vector<const Value*> ancestors);
	void clear_snapshot();
};

class Debugger_server {
public:
	bool active = false;
	std::string token;
	int listen_fd = -1;

	std::mutex registry_m;
	int next_thread_id = 1;
	std::map<int, Debugger_thread*> threads;
	std::map<Request*, Debugger_thread*> by_request;

	std::mutex client_m;
	int client_fd = -1;
	bool hello_done = false;
	bool closing = false;

	std::mutex wait_m;
	std::condition_variable wait_cv;
	bool configured = false;

	std::mutex bp_m;
	std::map<std::string, std::set<int>> breakpoints;
	std::atomic<bool> has_breakpoints{false};

	std::mutex entry_m;
	bool stop_on_entry = false;
	bool stop_on_entry_consumed = false;

	void start(int port, const std::string& atoken, bool await_client);
	void accept_loop();
	void handle_connection(int fd);
	void handle_line(int fd, const std::string& line, bool& authenticated, bool& close_conn);
	bool handle_message(const JVal& msg, JVal& response, bool& authenticated, bool& close_conn);
	void send_line(const std::string& line);
	void send_event(const std::string& event, const JVal& body);
	void send_response(int fd, const JVal& response);
	void send_error(int fd, const JVal& id, const std::string& code, const std::string& message);
	bool has_client();
	void wait_until_configured();
	void cleanup_session();
	void resume_all();
	Debugger_thread* find_thread(int id);
	std::string run_job(Debugger_thread* t, std::function<std::string(Debugger_thread*)> fn);
	std::string set_breakpoints(const JVal& params);
};

static Debugger_server* g_debugger = nullptr;
static std::string g_config_file;

void debugger_set_config_file(const char* path) {
	g_config_file = path ? normalize_path(path) : "";
}

void Debugger_thread::clear_snapshot() {
	frames.clear();
	handles.clear();
	next_frame_id = 1;
	next_handle_id = 1;
}

std::string Debugger_thread::path_for_file(uint file_no) {
	if(!file_no) return "";
	auto it = file_paths.find(file_no);
	if(it != file_paths.end())
		return it->second;
	std::string raw;
	if(const String* spec = request->get_used_filespec(file_no))
		raw = to_std(*spec);
	std::string normalized = normalize_path(raw);
	file_paths[file_no] = normalized;
	return normalized;
}

void Debugger_thread::on_origin(uint file_no, uint line, uint col) {
	VMethodFrame* frame = request->get_method_frame();
	if(frame != last_frame) {
		call_origins[frame] = last_origin;
		last_frame = frame;
	}
	current_frame = frame;
	current_origin = Operation::Origin::create(file_no, line, col);
	current_file_no = file_no;
	current_line = (int)line + 1;
	current_col = (int)col + 1;
	current_file = file_no ? path_for_file(file_no) : "";
	Operation::Origin previous = last_origin;
	last_origin = current_origin;
	(void)previous;

	bool line_changed = true;
	{
		auto& cols = frame_line_first_cols[frame];
		auto col_it = cols.find(current_line);
		if(col_it == cols.end()) {
			cols[current_line] = current_col;
		}
		auto it = frame_last_lines.find(frame);
		if(it != frame_last_lines.end() && it->second == current_line) {
			line_changed = false;
		} else if(col_it != cols.end() && col_it->second != current_col) {
			// Re-entering a line from a multiline expression continuation is
			// not a new pass over the statement (its first origin has a
			// different column); loops re-enter at the statement column.
			line_changed = false;
		}
		frame_last_lines[frame] = current_line;
	}

	if(!server || !server->has_client())
		return;

	if(arm_entry) {
		bool skip = false;
		if(!g_config_file.empty() && current_file == g_config_file)
			skip = true;
		if(frame) {
			try {
				VStateless_class* cls = frame->self().get_class();
				if(cls && cls->type() && strcmp(cls->type(), "httpd") == 0)
					skip = true;
				if(frame->method.name) {
					std::string mn = to_std(*frame->method.name);
					if(mn == "auto" || mn == "conf" || mn == "use")
						skip = true;
				}
			} catch(...) {}
		}
		if(!skip) {
			arm_entry = false;
			stop_here("entry");
			return;
		}
	}

	bool pause = false;
	bool step = false;
	StepMode mode = STEP_NONE;
	{
		std::lock_guard<std::mutex> lk(m);
		pause = pause_requested;
		pause_requested = false;
		mode = step_mode;
		if(step_mode != STEP_NONE) {
			int depth = parser_depth(frame);
			bool step_line_changed = current_line != step_line;
			if(step_mode == STEP_OVER) {
				if(frame == step_frame) {
					if(step_line_changed) step = true;
				} else if(depth < step_depth)
					step = true;
			} else if(step_mode == STEP_INTO) {
				if(frame != step_frame || step_line_changed) step = true;
			} else if(step_mode == STEP_OUT) {
				if(depth < step_depth) step = true;
			}
		}
	}

	if(server->has_breakpoints.load() && line_changed && file_no) {
		bool hit = false;
		{
			std::lock_guard<std::mutex> lk(server->bp_m);
			auto it = server->breakpoints.find(current_file);
			hit = it != server->breakpoints.end() && it->second.count(current_line) != 0;
		}
		if(hit) {
			stop_here("breakpoint");
			return;
		}
	}

	if(pause) {
		stop_here("pause");
		return;
	}

	if(mode != STEP_NONE && step) {
		stop_here("step");
		return;
	}
}

void Debugger_thread::begin_target() {
	if(!server) return;
	bool arm = false;
	{
		std::lock_guard<std::mutex> lk(server->entry_m);
		if(server->stop_on_entry && !server->stop_on_entry_consumed) {
			server->stop_on_entry_consumed = true;
			arm = true;
		}
	}
	if(arm)
		arm_entry = true;
}

void Debugger_thread::stop_here(const char* reason) {
	if(!server || !server->has_client())
		return;

	{
		std::lock_guard<std::mutex> lk(m);
		clear_snapshot();
		stopped = true;
		step_mode = STEP_NONE;
		step_frame = nullptr;
		pause_requested = false;
	}
	SAPI::set_response_timeout(request->sapi_info, 0);

	JVal body = JVal::object();
	body.add("threadId", JVal::number(id));
	body.add("reason", JVal::string(reason));
	server->send_event("stopped", body);

	pause_loop();

	SAPI::set_response_timeout(request->sapi_info, request->response.timeout);
	{
		std::lock_guard<std::mutex> lk(m);
		clear_snapshot();
	}
}

void Debugger_thread::pause_loop() {
	for(;;) {
		std::shared_ptr<DebugJob> job;
		{
			std::unique_lock<std::mutex> lk(m);
			cv.wait(lk, [&] { return !stopped || !jobs.empty(); });
			if(!stopped)
				break;
			if(jobs.empty())
				continue;
			job = jobs.front();
			jobs.pop_front();
		}
		std::string result;
		try {
			result = job->fn(this);
		} catch(const Exception& e) {
			JVal err = JVal::object();
			JVal eo = JVal::object();
			eo.add("code", JVal::string("debugger_error"));
			eo.add("message", JVal::string(e.comment() ? e.comment() : "debugger error"));
			err.add("error", eo);
			result = json_serialize(err);
		} catch(const std::exception& e) {
			JVal err = JVal::object();
			JVal eo = JVal::object();
			eo.add("code", JVal::string("debugger_error"));
			eo.add("message", JVal::string(e.what()));
			err.add("error", eo);
			result = json_serialize(err);
		} catch(...) {
			JVal err = JVal::object();
			JVal eo = JVal::object();
			eo.add("code", JVal::string("debugger_error"));
			eo.add("message", JVal::string("debugger error"));
			err.add("error", eo);
			result = json_serialize(err);
		}
		{
			std::lock_guard<std::mutex> jl(job->m);
			job->result = result;
			job->done = true;
		}
		job->cv.notify_all();
	}
}

// ---------------------------------------------------------------- value formatting

static bool is_tainted_string(const String& s) {
	return s.is_not_just_lang() || s.just_lang() == String::L_TAINTED;
}

static std::string bool_preview(bool v) { return v ? "true" : "false"; }

ValueFormat Debugger_thread::format_value(Value* value, std::vector<const Value*> ancestors) {
	ValueFormat out;
	if(!value) {
		out.type = "void";
		out.preview = "void";
		return out;
	}
	for(const Value* a: ancestors) {
		if(a == value) {
			out.type = value->type();
			out.preview = "<cycle>";
			return out;
		}
	}
	try {
		if(value->is_void()) {
			out.type = "void";
			out.preview = "void";
			return out;
		}
		if(VJunction* j = dynamic_cast<VJunction*>(value)) {
			out.type = "junction";
			const Junction& jn = j->junction();
			if(jn.code)
				out.preview = "<code>";
			else if(jn.method && jn.method->name)
				out.preview = "<method:" + to_std(*jn.method->name) + ">";
			else
				out.preview = "<junction>";
			return out;
		}
		if(VInt* vi = dynamic_cast<VInt*>(value)) {
			out.type = "int";
			out.preview = std::to_string(vi->get_int());
			return out;
		}
		if(VDouble* vd = dynamic_cast<VDouble*>(value)) {
			out.type = "double";
			char buf[64];
			pa_snprintf(buf, sizeof(buf), "%.15g", vd->get_double());
			out.preview = buf;
			return out;
		}
		if(VBool* vb = dynamic_cast<VBool*>(value)) {
			out.type = "bool";
			out.preview = bool_preview(vb->get_bool());
			return out;
		}
		if(VString* vs = dynamic_cast<VString*>(value)) {
			const String& s = vs->string();
			out.type = "string";
			if(!request->charsets.source().isUTF8())
				out.type += " (" + std::string(request->charsets.source().NAME_CSTR()) + ")";
			bool tainted = false;
			out.preview = utf8_string_preview(s, *request, tainted);
			return out;
		}
		if(VFile* vf = dynamic_cast<VFile*>(value)) {
			Charset* cs = vf->charset() ? vf->charset() : &request->charsets.source();
			out.type = std::string("file (") + (cs ? cs->NAME_CSTR() : "?") + ")";
			std::string fname = "noname", mode = "?", ctype = "";
			if(HashStringValue* fields = vf->fields().count() ? &vf->fields() : nullptr) {
				if(Value* v = fields->get("name")) if(const String* s = v->get_string()) fname = to_std(*s);
				if(Value* v = fields->get("mode")) if(const String* s = v->get_string()) mode = to_std(*s);
				if(Value* v = fields->get("content-type")) if(const String* s = v->get_string()) ctype = to_std(*s);
			}
			out.preview = "file " + quote_preview(fname) + " " + std::to_string(vf->value_size()) + " bytes " + mode;
			if(!ctype.empty()) out.preview += " " + ctype;
			out.expandable = true;
			return out;
		}
		if(VDate* vdate = dynamic_cast<VDate*>(value)) {
			out.type = "date";
			try { out.preview = to_std(*vdate->get_sql_string()); } catch(...) { out.preview = "<date>"; }
			return out;
		}
		if(dynamic_cast<VRegex*>(value)) {
			out.type = "regex";
			out.preview = "<regex>";
			return out;
		}
		if(VImage* vimg = dynamic_cast<VImage*>(value)) {
			out.type = "image";
			(void)vimg;
			out.preview = "<image>";
			return out;
		}
		if(strcmp(value->type(), "hashfile") == 0) {
			out.type = "hashfile";
			out.preview = "<hashfile>";
			return out;
		}
		if(VXdoc* xdoc = dynamic_cast<VXdoc*>(value)) {
			out.type = "xdoc";
			(void)xdoc;
			out.preview = "<xdoc>";
			return out;
		}
		if(dynamic_cast<VXnode*>(value)) {
			out.type = "xnode";
			out.preview = "<xnode>";
			return out;
		}
		if(VTable* vt = dynamic_cast<VTable*>(value)) {
			out.type = "table";
			Table* t = vt->get_table();
			if(!t) {
				out.preview = "table 0x0";
			} else {
				size_t rows = t->count();
				size_t cols = t->columns() ? t->columns()->count() : t->max_cells();
				out.preview = "table " + std::to_string(rows) + "x" + std::to_string(cols);
				out.expandable = rows > 0;
			}
			return out;
		}
		if(VArray* va = dynamic_cast<VArray*>(value)) {
			out.type = "array";
			ArrayValue& a = va->array();
			size_t used = a.used();
			out.preview = "array (" + std::to_string(used) + ")";
			out.expandable = used > 0;
			return out;
		}
		if(VHashBase* vh = dynamic_cast<VHashBase*>(value)) {
			out.type = "hash";
			HashStringValue& h = vh->hash();
			out.preview = "{" + std::to_string(h.count()) + "}";
			out.expandable = h.count() > 0 || vh->get_default() != nullptr;
			return out;
		}
		if(VObject* vo = dynamic_cast<VObject*>(value)) {
			std::string cname = value->type() ? value->type() : "object";
			out.type = "object";
			HashStringValue* own = vo->get_fields();
			HashStringProperty* props = vo->get_class() ? vo->get_class()->get_properties() : nullptr;
			size_t n = (own ? own->count() : 0) + (props ? props->count() : 0);
			out.preview = cname + " (" + std::to_string(n) + ")";
			out.expandable = n > 0;
			return out;
		}
		if(VClass* vc = dynamic_cast<VClass*>(value)) {
			out.type = "class";
			out.preview = vc->type();
			HashStringProperty* props = vc->get_properties();
			out.expandable = props && props->count() > 0;
			return out;
		}
		if(dynamic_cast<VStateless_class*>(value)) {
			out.type = "class";
			out.preview = value->type();
			out.expandable = false;
			return out;
		}
		out.type = value->type() ? value->type() : "unknown";
		out.preview = "<" + out.type + ">";
		return out;
	} catch(const Exception&) {
		out.type = value && value->type() ? value->type() : "unknown";
		out.preview = "<unavailable>";
		return out;
	} catch(...) {
		out.type = "unknown";
		out.preview = "<unavailable>";
		return out;
	}
}

VarItem Debugger_thread::make_item(const std::string& name, Value* value, std::vector<const Value*> ancestors) {
	VarItem item;
	item.name = name;
	item.target = value;
	item.ancestors = ancestors;
	ValueFormat f = format_value(value, ancestors);
	item.value = f.preview;
	item.type = f.type;
	item.truncated = f.truncated;
	return item;
}

static bool property_is_plain_value(Property* p) {
	return p && p->value && !p->getter && !p->setter;
}

std::vector<VarItem> Debugger_thread::collect_fields(Value* object, VMethodFrame* frame) {
	std::vector<VarItem> items;
	if(!object) return items;
	std::map<std::string, VarItem> names;
	std::vector<const Value*> ancestors;
	ancestors.push_back(object);
	if(VObject* vo = dynamic_cast<VObject*>(object)) {
		if(HashStringValue* fields = vo->get_fields()) {
			for(HashStringValue::Iterator i(*fields); i; i.next())
				names[to_std(i.key())] = make_item(to_std(i.key()), i.value(), ancestors);
		}
		if(VClass* vc = dynamic_cast<VClass*>(vo->get_class())) {
			if(HashStringProperty* props = vc->get_properties()) {
				for(HashStringProperty::Iterator i(*props); i; i.next()) {
					std::string n = to_std(i.key());
					Property* p = i.value();
					if(property_is_plain_value(p)) {
						if(!names.count(n))
							names[n] = make_item(n, p->value, ancestors);
					} else if(p && (p->getter || p->setter)) {
						if(names.count(n)) {
							names[n].value = "<property>";
							names[n].type = "property";
							names[n].target = nullptr;
						} else {
							VarItem it;
							it.name = n;
							it.value = "<property>";
							it.type = "property";
							names[n] = it;
						}
					}
				}
			}
		}
	} else if(VClass* vc = dynamic_cast<VClass*>(object)) {
		for(auto& p: collect_class(vc))
			names[p.name] = p;
	} else if(VHashBase* hb = dynamic_cast<VHashBase*>(object)) {
		HashStringValue& h = hb->hash();
		for(HashStringValue::Iterator i(h); i; i.next())
			names[to_std(i.key())] = make_item(to_std(i.key()), i.value(), ancestors);
		if(Value* def = hb->get_default())
			names["_default"] = make_item("_default", def, ancestors);
	}
	(void)frame;
	for(auto& p: names)
		items.push_back(p.second);
	return items;
}

std::vector<VarItem> Debugger_thread::collect_class(VStateless_class* cls) {
	std::vector<VarItem> items;
	if(!cls) return items;
	std::vector<const Value*> ancestors;
	std::map<std::string, VarItem> names;
	VClass* vc = dynamic_cast<VClass*>(cls);
	if(!vc) return items;
	if(HashStringProperty* props = vc->get_properties()) {
		for(HashStringProperty::Iterator i(*props); i; i.next()) {
			std::string n = to_std(i.key());
			Property* p = i.value();
			if(property_is_plain_value(p)) {
				names[n] = make_item(n, p->value, ancestors);
			} else if(p && (p->getter || p->setter)) {
				VarItem it;
				it.name = n;
				it.value = "<property>";
				it.type = "property";
				names[n] = it;
			}
		}
	}
	for(auto& p: names)
		items.push_back(p.second);
	return items;
}

struct MyCollectInfo {
	std::vector<std::pair<std::string, Value*>>* items;
};
static void collect_my_cb(const String::Body& key, Value* value, MyCollectInfo* info) {
	info->items->emplace_back(to_std(key), value);
}

std::vector<VarItem> Debugger_thread::collect_locals(VMethodFrame* frame) {
	std::vector<VarItem> items;
	VParserMethodFrame* pf = dynamic_cast<VParserMethodFrame*>(frame);
	if(!pf) return items;
	std::vector<const Value*> ancestors;
	ancestors.push_back(frame);
	std::set<std::string> emitted;
	const Method& method = pf->method;
	if(method.params_names) {
		for(size_t i = 0; i < method.params_names->count(); i++) {
			const String* name = method.params_names->get(i);
			if(!name) continue;
			std::string n = to_std(*name);
			emitted.insert(n);
			Value* v = pf->my.get(*name);
			items.push_back(make_item(n, v, ancestors));
		}
	}
	if(method.extra_params) {
		std::string n = to_std(*method.extra_params);
		if(!emitted.count(n)) {
			emitted.insert(n);
			items.push_back(make_item(n, pf->my.get(*method.extra_params), ancestors));
		}
	}
	if(method.named_params) {
		for(size_t i = 0; i < method.named_params->count(); i++) {
			const String* name = method.named_params->get(i);
			if(!name) continue;
			std::string n = to_std(*name);
			if(!emitted.count(n)) {
				emitted.insert(n);
				items.push_back(make_item(n, pf->my.get(*name), ancestors));
			}
		}
	}
	// remaining locals sorted alphabetically
	std::vector<std::pair<std::string, Value*>> mylocals;
	MyCollectInfo info{&mylocals};
	pf->my.for_each(collect_my_cb, &info);
	std::sort(mylocals.begin(), mylocals.end(), [](const std::pair<std::string, Value*>& a, const std::pair<std::string, Value*>& b) {
		return a.first < b.first;
	});
	for(auto& p: mylocals) {
		if(emitted.count(p.first)) continue;
		emitted.insert(p.first);
		items.push_back(make_item(p.first, p.second, ancestors));
	}
	if(pf->my_result) {
		items.push_back(make_item("result", pf->my_result, ancestors));
	}
	return items;
}

std::vector<VarItem> Debugger_thread::collect_value(Value* value, std::vector<const Value*> ancestors) {
	std::vector<VarItem> items;
	if(!value) return items;
	std::vector<const Value*> next = ancestors;
	bool present = false;
	for(const Value* a: ancestors) if(a == value) present = true;
	if(!present) next.push_back(value);
	if(VTable* vt = dynamic_cast<VTable*>(value)) {
		Table* t = vt->get_table();
		if(!t) return items;
		ArrayString* cols = t->columns();
		for(size_t row = 0; row < t->count(); row++) {
			ArrayString* r = t->get(row);
			std::string preview = "{";
			for(size_t c = 0; c < r->count(); c++) {
				if(c) preview += ", ";
				if(cols && c < cols->count())
					preview += to_std(*cols->get(c)) + ": ";
				const String* cell = r->get(c);
				if(cell) preview += quote_preview(to_std(*cell));
				else preview += "void";
			}
			preview += "}";
			VarItem it;
			it.name = std::to_string(row);
			it.value = preview;
			it.type = "row";
			items.push_back(it);
		}
		return items;
	}
	if(VArray* va = dynamic_cast<VArray*>(value)) {
		ArrayValue& a = va->array();
		for(size_t i = 0; i < a.count(); i++) {
			Value* v = a.get(i);
			if(v)
				items.push_back(make_item(std::to_string(i), v, next));
		}
		return items;
	}
	if(VFile* vf = dynamic_cast<VFile*>(value)) {
		if(HashStringValue* fields = &vf->fields()) {
			std::map<std::string, VarItem> names;
			for(HashStringValue::Iterator i(*fields); i; i.next())
				names[to_std(i.key())] = make_item(to_std(i.key()), i.value(), next);
			for(auto& p: names) items.push_back(p.second);
		}
		VarItem content;
		content.name = vf->is_text_mode() ? "text" : "hex";
		content.type = "string";
		try {
			if(vf->is_text_mode()) {
				const char* ptr = vf->value_ptr();
				size_t len = vf->value_size();
				Charset* cs = vf->charset() ? vf->charset() : &request->charsets.source();
				std::string bytes;
				if(cs && !cs->isUTF8()) {
					String::C converted = Charset::transcode(String::C(ptr, len), *cs, pa_UTF8_charset);
					bytes.assign(converted.str, converted.length);
				} else
					bytes.assign(ptr, len);
				bool tr = false;
				std::string shown = truncate_utf8(bytes, MAX_STRING_PREVIEW, tr);
				content.value = quote_preview(shown);
				if(tr) content.truncated = true;
			} else {
				const char* ptr = vf->value_ptr();
				size_t len = std::min<size_t>(vf->value_size(), 128);
				static const char* hex = "0123456789abcdef";
				std::string hx = "0x";
				for(size_t k = 0; k < len; k++) {
					hx += hex[(unsigned char)ptr[k] >> 4];
					hx += hex[(unsigned char)ptr[k] & 15];
				}
				if(vf->value_size() > len) hx += "...";
				content.value = hx;
			}
		} catch(...) {
			content.value = "<unavailable>";
		}
		items.push_back(content);
		return items;
	}
	if(VHashBase* vh = dynamic_cast<VHashBase*>(value)) {
		HashStringValue& h = vh->hash();
		std::map<std::string, VarItem> names;
		for(HashStringValue::Iterator i(h); i; i.next())
			names[to_std(i.key())] = make_item(to_std(i.key()), i.value(), next);
		if(Value* def = vh->get_default())
			names["_default"] = make_item("_default", def, next);
		for(auto& p: names) items.push_back(p.second);
		return items;
	}
	if(VObject* vo = dynamic_cast<VObject*>(value)) {
		return collect_fields(value, nullptr);
	}
	if(VClass* vc = dynamic_cast<VClass*>(value)) {
		return collect_class(vc);
	}
	return items;
}

std::vector<VarItem> Debugger_thread::collect_handle(HandleEntry& h) {
	switch(h.kind) {
		case HandleEntry::LOCALS:
			return collect_locals(h.frame);
		case HandleEntry::SELF:
			if(h.value) {
				if(dynamic_cast<VObject*>(h.value) || dynamic_cast<VClass*>(h.value))
					return collect_fields(h.value, h.frame);
				return collect_value(h.value, h.ancestors);
			}
			return {};
		case HandleEntry::GLOBALS:
			return collect_class(h.klass);
		case HandleEntry::VALUE:
			return collect_value(h.value, h.ancestors);
	}
	return {};
}

int Debugger_thread::add_handle(const HandleEntry& h) {
	int id = next_handle_id++;
	handles[id] = h;
	return id;
}

std::string Debugger_thread::do_stack_trace() {
	std::vector<FrameEntry> stack;
	VMethodFrame* f = current_frame ? current_frame : request->get_method_frame();
	while(f && stack.size() < (size_t)MAX_FRAMES) {
		FrameEntry e;
		e.frame = f;
		stack.push_back(e);
		f = f->caller();
	}
	for(size_t k = 0; k < stack.size(); k++) {
		if(k == 0) {
			stack[k].file = current_file;
			stack[k].line = current_line;
		} else {
			VMethodFrame* child = stack[k - 1].frame;
			auto it = call_origins.find(child);
			if(it != call_origins.end()) {
				Operation::Origin o = it->second;
				if(o.file_no) {
					stack[k].file = path_for_file(o.file_no);
					stack[k].line = (int)o.line + 1;
				}
			}
		}
	}
	frames.clear();
	next_frame_id = 1;
	JVal out = JVal::object();
	JVal arr = JVal::array();
	for(auto& e: stack) {
		int fid = next_frame_id++;
		frames[fid] = e;
		VMethodFrame* fr = e.frame;
		std::string method_name = fr->method.name ? to_std(*fr->method.name) : "";
		std::string class_name;
		try {
			VStateless_class* cls = fr->self().get_class();
			if(cls && cls->type()) class_name = cls->type();
		} catch(...) {}
		std::string display = class_name.empty() || class_name == "MAIN"
			? method_name
			: class_name + ":" + method_name;
		JVal jf = JVal::object();
		jf.add("id", JVal::number(fid));
		jf.add("name", JVal::string(display));
		JVal src = JVal::object();
		src.add("path", JVal::string(e.file));
		jf.add("source", src);
		jf.add("line", JVal::number(e.line));
		arr.push(jf);
	}
	out.add("stackFrames", arr);
	out.add("totalFrames", JVal::number((long long)stack.size()));
	out.add("truncated", JVal::boolean(stack.size() >= (size_t)MAX_FRAMES));
	return json_serialize(out);
}

std::string Debugger_thread::do_scopes(int frame_id) {
	auto it = frames.find(frame_id);
	JVal out = JVal::object();
	JVal arr = JVal::array();
	if(it == frames.end()) {
		out.add("scopes", arr);
		return json_serialize(out);
	}
	VMethodFrame* fr = it->second.frame;
	bool parser_frame = dynamic_cast<VParserMethodFrame*>(fr) != nullptr;
	if(parser_frame) {
		HandleEntry h;
		h.kind = HandleEntry::LOCALS;
		h.frame = fr;
		int ref = add_handle(h);
		JVal s = JVal::object();
		s.add("name", JVal::string("Locals"));
		s.add("variablesReference", JVal::number(ref));
		s.add("expensive", JVal::boolean(false));
		arr.push(s);
	}
	{
		HandleEntry h;
		h.kind = HandleEntry::SELF;
		h.frame = fr;
		h.value = &fr->self();
		int ref = add_handle(h);
		JVal s = JVal::object();
		s.add("name", JVal::string("Self"));
		s.add("variablesReference", JVal::number(ref));
		s.add("expensive", JVal::boolean(false));
		arr.push(s);
	}
	{
		HandleEntry h;
		h.kind = HandleEntry::GLOBALS;
		h.klass = &request->main_class;
		int ref = add_handle(h);
		JVal s = JVal::object();
		s.add("name", JVal::string("Globals"));
		s.add("variablesReference", JVal::number(ref));
		s.add("expensive", JVal::boolean(false));
		arr.push(s);
	}
	out.add("scopes", arr);
	return json_serialize(out);
}

std::string Debugger_thread::do_variables(int ref, int start, int count) {
	JVal out = JVal::object();
	JVal arr = JVal::array();
	auto it = handles.find(ref);
	if(it == handles.end()) {
		out.add("variables", arr);
		return json_serialize(out);
	}
	std::vector<VarItem> items = collect_handle(it->second);
	if(start < 0) start = 0;
	if(count <= 0 || count > (int)MAX_CHILDREN) count = (int)MAX_CHILDREN;
	bool truncated = false;
	size_t from = (size_t)start;
	if(from > items.size()) from = items.size();
	size_t to = std::min(items.size(), from + (size_t)count);
	if(to < items.size()) truncated = true;
	for(size_t i = from; i < to; i++) {
		VarItem& item = items[i];
		JVal v = JVal::object();
		v.add("name", JVal::string(item.name));
		v.add("value", JVal::string(item.value));
		v.add("type", JVal::string(item.type));
		int child_ref = 0;
		if(item.target) {
			bool cycle = false;
			for(const Value* a: item.ancestors)
				if(a == item.target) { cycle = true; break; }
			if(!cycle) {
				ValueFormat f = format_value(item.target, item.ancestors);
				if(f.expandable) {
					HandleEntry h;
					h.kind = HandleEntry::VALUE;
					h.value = item.target;
					h.ancestors = item.ancestors;
					h.ancestors.push_back(item.target);
					child_ref = add_handle(h);
				}
			}
		}
		v.add("variablesReference", JVal::number(child_ref));
		if(item.truncated) v.add("truncated", JVal::boolean(true));
		arr.push(v);
	}
	out.add("variables", arr);
	if(truncated) out.add("truncated", JVal::boolean(true));
	return json_serialize(out);
}

// ---------------------------------------------------------------- server

static void* accept_thread_main(void* arg) {
	((Debugger_server*)arg)->accept_loop();
	return nullptr;
}

struct ConnArg {
	Debugger_server* server;
	int fd;
};

static void* connection_thread_main(void* arg) {
	ConnArg* ca = (ConnArg*)arg;
	ca->server->handle_connection(ca->fd);
	delete ca;
	return nullptr;
}

void Debugger_server::start(int port, const std::string& atoken, bool await_client) {
	token = atoken;
	active = true;
	listen_fd = socket(AF_INET, SOCK_STREAM, 0);
	if(listen_fd < 0) {
		fprintf(stderr, "{\"error\":{\"code\":\"bind_failed\",\"message\":\"cannot create debugger socket\"}}\n");
		fflush(stderr);
		exit(1);
	}
	int one = 1;
	setsockopt(listen_fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
	struct sockaddr_in addr;
	memset(&addr, 0, sizeof(addr));
	addr.sin_family = AF_INET;
	addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	addr.sin_port = htons((unsigned short)port);
	if(bind(listen_fd, (struct sockaddr*)&addr, sizeof(addr)) != 0 || listen(listen_fd, 16) != 0) {
		int e = errno;
		close(listen_fd);
		listen_fd = -1;
		fprintf(stderr, "{\"error\":{\"code\":\"bind_failed\",\"message\":\"cannot bind debugger socket on 127.0.0.1:%d: %s\"}}\n", port, strerror(e));
		fflush(stderr);
		exit(1);
	}
	pthread_t th;
	pthread_attr_t attr;
	pthread_attr_init(&attr);
	pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
	if(pthread_create(&th, &attr, accept_thread_main, this) != 0) {
		fprintf(stderr, "{\"error\":{\"code\":\"thread_failed\",\"message\":\"cannot start debugger accept thread\"}}\n");
		fflush(stderr);
		exit(1);
	}
	pthread_attr_destroy(&attr);
	(void)await_client;
}

void Debugger_server::accept_loop() {
	while(active) {
		struct sockaddr_in addr;
		socklen_t len = sizeof(addr);
		int fd = accept(listen_fd, (struct sockaddr*)&addr, &len);
		if(fd < 0) {
			if(errno == EINTR) continue;
			break;
		}
		// loopback only
		if((ntohl(addr.sin_addr.s_addr) >> 24) != 127) {
			close(fd);
			continue;
		}
		pthread_t th;
		pthread_attr_t attr;
		pthread_attr_init(&attr);
		pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
		ConnArg* ca = new ConnArg{this, fd};
		if(pthread_create(&th, &attr, connection_thread_main, ca) != 0) {
			delete ca;
			close(fd);
		}
		pthread_attr_destroy(&attr);
	}
}

bool Debugger_server::has_client() {
	std::lock_guard<std::mutex> lk(client_m);
	return client_fd >= 0;
}

void Debugger_server::send_line(const std::string& line) {
	std::lock_guard<std::mutex> lk(client_m);
	if(client_fd < 0) return;
	std::string data = line;
	data += "\n";
	size_t sent = 0;
	while(sent < data.size()) {
		ssize_t n = send(client_fd, data.data() + sent, data.size() - sent, 0);
		if(n <= 0) break;
		sent += (size_t)n;
	}
}

void Debugger_server::send_event(const std::string& event, const JVal& body) {
	JVal msg = JVal::object();
	msg.add("event", JVal::string(event));
	msg.add("body", body);
	send_line(json_serialize(msg));
}

void Debugger_server::send_response(int fd, const JVal& response) {
	std::string data = json_serialize(response);
	data += "\n";
	size_t sent = 0;
	while(sent < data.size()) {
		ssize_t n = send(fd, data.data() + sent, data.size() - sent, 0);
		if(n <= 0) break;
		sent += (size_t)n;
	}
}

void Debugger_server::send_error(int fd, const JVal& id, const std::string& code, const std::string& message) {
	JVal resp = JVal::object();
	resp.add("id", id);
	JVal err = JVal::object();
	err.add("code", JVal::string(code));
	err.add("message", JVal::string(message));
	resp.add("error", err);
	send_response(fd, resp);
}

void Debugger_server::wait_until_configured() {
	std::unique_lock<std::mutex> lk(wait_m);
	wait_cv.wait(lk, [&] { return configured; });
}

Debugger_thread* Debugger_server::find_thread(int id) {
	std::lock_guard<std::mutex> lk(registry_m);
	auto it = threads.find(id);
	return it == threads.end() ? nullptr : it->second;
}

std::string Debugger_server::run_job(Debugger_thread* t, std::function<std::string(Debugger_thread*)> fn) {
	auto job = std::make_shared<DebugJob>();
	job->fn = std::move(fn);
	{
		std::lock_guard<std::mutex> lk(t->m);
		if(!t->stopped) {
			JVal err = JVal::object();
			JVal eo = JVal::object();
			eo.add("code", JVal::string("not_stopped"));
			eo.add("message", JVal::string("thread is not stopped"));
			err.add("error", eo);
			return json_serialize(err);
		}
		t->jobs.push_back(job);
	}
	t->cv.notify_one();
	std::unique_lock<std::mutex> lk(job->m);
	job->cv.wait(lk, [&] { return job->done; });
	return job->result;
}

void Debugger_server::cleanup_session() {
	bp_m.lock();
	breakpoints.clear();
	has_breakpoints.store(false);
	bp_m.unlock();
	{
		std::lock_guard<std::mutex> lk(entry_m);
		stop_on_entry = false;
		stop_on_entry_consumed = false;
	}
	resume_all();
}

void Debugger_server::resume_all() {
	std::vector<Debugger_thread*> list;
	{
		std::lock_guard<std::mutex> lk(registry_m);
		for(auto& p: threads)
			list.push_back(p.second);
	}
	for(Debugger_thread* t: list) {
		std::lock_guard<std::mutex> lk(t->m);
		t->stopped = false;
		t->pause_requested = false;
		t->step_mode = Debugger_thread::STEP_NONE;
		t->step_frame = nullptr;
		t->arm_entry = false;
		t->jobs.clear();
		t->cv.notify_all();
	}
}

void Debugger_server::handle_connection(int fd) {
	{
		std::lock_guard<std::mutex> lk(client_m);
		if(client_fd >= 0) {
			// Read the first line so the rejection can echo the request id.
			struct timeval tv;
			tv.tv_sec = 1;
			tv.tv_usec = 0;
			setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
			std::string line;
			char ch;
			while(line.size() < 65536) {
				ssize_t n = recv(fd, &ch, 1, 0);
				if(n <= 0) break;
				if(ch == '\n') break;
				line += ch;
			}
			JVal id = JVal::null();
			JVal parsed;
			JParser parser(line);
			if(!line.empty() && parser.parse(parsed) && parsed.type == JVal::OBJ) {
				if(const JVal* pid = parsed.get("id"))
					id = *pid;
			}
			JVal err = JVal::object();
			err.add("id", id);
			JVal eo = JVal::object();
			eo.add("code", JVal::string("session_busy"));
			eo.add("message", JVal::string("another debugger session is active"));
			err.add("error", eo);
			std::string data = json_serialize(err) + "\n";
			size_t sent = 0;
			while(sent < data.size()) {
				ssize_t n = send(fd, data.data() + sent, data.size() - sent, 0);
				if(n <= 0) break;
				sent += (size_t)n;
			}
			close(fd);
			return;
		}
		client_fd = fd;
		hello_done = false;
		closing = false;
	}
	bool authenticated = false;
	bool close_conn = false;
	std::string buf;
	char chunk[4096];
	while(!close_conn) {
		ssize_t n = recv(fd, chunk, sizeof(chunk), 0);
		if(n <= 0) break;
		buf.append(chunk, (size_t)n);
		for(;;) {
			size_t nl = buf.find('\n');
			if(nl == std::string::npos) break;
			std::string line = buf.substr(0, nl);
			buf.erase(0, nl + 1);
			if(!line.empty() && line.back() == '\r') line.pop_back();
			if(line.size() > MAX_MESSAGE_BYTES) {
				JVal err = JVal::object();
				err.add("id", JVal::null());
				JVal eo = JVal::object();
				eo.add("code", JVal::string("message_too_large"));
				eo.add("message", JVal::string("JSON message exceeds 1 MiB"));
				err.add("error", eo);
				send_response(fd, err);
				close_conn = true;
				break;
			}
			handle_line(fd, line, authenticated, close_conn);
			if(close_conn) break;
		}
		if(buf.size() > MAX_MESSAGE_BYTES) {
			JVal err = JVal::object();
			err.add("id", JVal::null());
			JVal eo = JVal::object();
			eo.add("code", JVal::string("message_too_large"));
			eo.add("message", JVal::string("JSON message exceeds 1 MiB"));
			err.add("error", eo);
			send_response(fd, err);
			break;
		}
	}
	{
		std::lock_guard<std::mutex> lk(client_m);
		if(client_fd == fd) {
			client_fd = -1;
			hello_done = false;
			closing = true;
		}
	}
	close(fd);
	cleanup_session();
}

void Debugger_server::handle_line(int fd, const std::string& line, bool& authenticated, bool& close_conn) {
	JVal msg;
	JParser parser(line);
	if(!parser.parse(msg) || msg.type != JVal::OBJ) {
		JVal err = JVal::object();
		err.add("id", JVal::null());
		JVal eo = JVal::object();
		eo.add("code", JVal::string("invalid_json"));
		eo.add("message", JVal::string("invalid JSON message"));
		err.add("error", eo);
		send_response(fd, err);
		return;
	}
	JVal response;
	bool close = false;
	handle_message(msg, response, authenticated, close);
	if(response.type == JVal::OBJ)
		send_response(fd, response);
	if(close) close_conn = true;
}

static bool safe_token_equal(const std::string& a, const std::string& b) {
	if(a.size() != b.size()) return false;
	unsigned char diff = 0;
	for(size_t i = 0; i < a.size(); i++)
		diff |= (unsigned char)a[i] ^ (unsigned char)b[i];
	return diff == 0;
}

bool Debugger_server::handle_message(const JVal& msg, JVal& response, bool& authenticated, bool& close_conn) {
	response = JVal::object();
	const JVal* idp = msg.get("id");
	JVal id = idp ? *idp : JVal::null();
	const JVal* methodp = msg.get("method");
	if(!methodp || methodp->type != JVal::STR) {
		send_error(0, id, "invalid_params", "method must be a string");
		return false;
	}
	const std::string& method = methodp->s;
	const JVal* params = msg.get("params");
	JVal empty = JVal::object();
	if(!params) params = &empty;

	if(method == "hello") {
		if(authenticated) {
			response.add("id", id);
			response.add("error", JVal::null());
			return false;
		}
		const std::string* tok = params->get_string("token");
		long long version = params->get_int("protocolVersion", 0);
		if(!tok || !safe_token_equal(*tok, token)) {
			JVal resp = JVal::object();
			resp.add("id", id);
			JVal eo = JVal::object();
			eo.add("code", JVal::string("unauthorized"));
			eo.add("message", JVal::string("invalid debugger token"));
			resp.add("error", eo);
			send_line(json_serialize(resp));
			close_conn = true;
			return false;
		}
		if(version != 1) {
			JVal resp = JVal::object();
			resp.add("id", id);
			JVal eo = JVal::object();
			eo.add("code", JVal::string("incompatible_version"));
			eo.add("message", JVal::string("unsupported protocolVersion (expected 1)"));
			resp.add("error", eo);
			send_line(json_serialize(resp));
			close_conn = true;
			return false;
		}
		authenticated = true;
		{
			std::lock_guard<std::mutex> lk(client_m);
			hello_done = true;
		}
		JVal result = JVal::object();
		result.add("protocolVersion", JVal::number(1));
		JVal caps = JVal::object();
		caps.add("supportsConfigurationDoneRequest", JVal::boolean(true));
		result.add("capabilities", caps);
		response.add("id", id);
		response.add("result", result);
		return true;
	}

	if(!authenticated) {
		JVal resp = JVal::object();
		resp.add("id", id);
		JVal eo = JVal::object();
		eo.add("code", JVal::string("unauthorized"));
		eo.add("message", JVal::string("hello handshake is required first"));
		resp.add("error", eo);
		send_line(json_serialize(resp));
		close_conn = true;
		return false;
	}

	auto ok = [&](const JVal& result) {
		response.add("id", id);
		response.add("result", result);
	};
	auto err = [&](const std::string& code, const std::string& message) {
		response.add("id", id);
		JVal eo = JVal::object();
		eo.add("code", JVal::string(code));
		eo.add("message", JVal::string(message));
		response.add("error", eo);
	};

	if(method == "setBreakpoints") {
		JVal result = JVal::object();
		JVal list = JVal::array();
		const JVal* source = params->get("source");
		const std::string* path = source ? source->get_string("path") : nullptr;
		if(!path) {
			err("invalid_params", "source.path is required");
			return true;
		}
		std::string normalized = normalize_path(*path);
		const JVal* bps = params->get("breakpoints");
		std::set<int> lines;
		std::vector<int> requested;
		if(bps && bps->type == JVal::ARR) {
			for(const JVal& bp: bps->arr) {
				int line = (int)bp.get_int("line", 0);
				if(line > 0) {
					lines.insert(line);
					requested.push_back(line);
				}
			}
		}
		{
			std::lock_guard<std::mutex> lk(bp_m);
			if(lines.empty()) breakpoints.erase(normalized);
			else breakpoints[normalized] = lines;
			has_breakpoints.store(!breakpoints.empty());
		}
		for(int line: requested) {
			bool verified = source_line_executable(normalized, line);
			JVal b = JVal::object();
			b.add("verified", JVal::boolean(verified));
			b.add("line", JVal::number(line));
			if(!verified)
				b.add("message", JVal::string("no executable code on this line"));
			list.push(b);
		}
		result.add("breakpoints", list);
		ok(result);
		return true;
	}

	if(method == "configurationDone") {
		{
			std::lock_guard<std::mutex> lk(entry_m);
			stop_on_entry = params->get_bool("stopOnEntry", false);
			stop_on_entry_consumed = false;
		}
		{
			std::lock_guard<std::mutex> lk(wait_m);
			configured = true;
		}
		wait_cv.notify_all();
		ok(JVal::object());
		return true;
	}

	if(method == "threads") {
		JVal result = JVal::object();
		JVal arr = JVal::array();
		std::lock_guard<std::mutex> lk(registry_m);
		for(auto& p: threads) {
			JVal t = JVal::object();
			t.add("id", JVal::number(p.second->id));
			t.add("name", JVal::string(p.second->name));
			arr.push(t);
		}
		result.add("threads", arr);
		ok(result);
		return true;
	}

	if(method == "stackTrace") {
		int tid = (int)params->get_int("threadId", 0);
		Debugger_thread* t = find_thread(tid);
		if(!t) { err("no_such_thread", "thread not found"); return true; }
		std::string r = run_job(t, [](Debugger_thread* th) { return th->do_stack_trace(); });
		JVal jr;
		JParser p(r);
		if(p.parse(jr) && jr.type == JVal::OBJ && jr.get("error")) {
			response.add("id", id);
			response.add("error", *jr.get("error"));
		} else {
			response.add("id", id);
			response.add("result", jr);
		}
		return true;
	}

	if(method == "scopes") {
		int fid = (int)params->get_int("frameId", 0);
		// find thread owning this frame id
		Debugger_thread* owner = nullptr;
		{
			std::lock_guard<std::mutex> lk(registry_m);
			for(auto& p: threads) {
				Debugger_thread* t = p.second;
				std::lock_guard<std::mutex> tl(t->m);
				if(t->frames.count(fid)) { owner = t; break; }
			}
		}
		if(!owner) { err("invalid_params", "unknown frameId"); return true; }
		std::string r = run_job(owner, [fid](Debugger_thread* th) { return th->do_scopes(fid); });
		JVal jr;
		JParser p(r);
		if(p.parse(jr) && jr.type == JVal::OBJ && jr.get("error")) {
			response.add("id", id);
			response.add("error", *jr.get("error"));
		} else {
			response.add("id", id);
			response.add("result", jr);
		}
		return true;
	}

	if(method == "variables") {
		int ref = (int)params->get_int("variablesReference", 0);
		int start = (int)params->get_int("start", 0);
		int count = (int)params->get_int("count", (long long)MAX_CHILDREN);
		Debugger_thread* owner = nullptr;
		{
			std::lock_guard<std::mutex> lk(registry_m);
			for(auto& p: threads) {
				Debugger_thread* t = p.second;
				std::lock_guard<std::mutex> tl(t->m);
				if(t->handles.count(ref)) { owner = t; break; }
			}
		}
		if(!owner) { err("invalid_params", "unknown variablesReference"); return true; }
		std::string r = run_job(owner, [ref, start, count](Debugger_thread* th) { return th->do_variables(ref, start, count); });
		JVal jr;
		JParser p(r);
		if(p.parse(jr) && jr.type == JVal::OBJ && jr.get("error")) {
			response.add("id", id);
			response.add("error", *jr.get("error"));
		} else {
			response.add("id", id);
			response.add("result", jr);
		}
		return true;
	}

	if(method == "continue" || method == "next" || method == "stepIn" || method == "stepOut") {
		int tid = (int)params->get_int("threadId", 0);
		Debugger_thread* t = find_thread(tid);
		if(!t) { err("no_such_thread", "thread not found"); return true; }
		{
			std::lock_guard<std::mutex> lk(t->m);
			if(!t->stopped) { err("not_stopped", "thread is not stopped"); return true; }
			if(method == "continue") {
				t->step_mode = Debugger_thread::STEP_NONE;
			} else if(method == "next") {
				t->step_mode = Debugger_thread::STEP_OVER;
				t->step_frame = t->current_frame;
				t->step_depth = parser_depth(t->current_frame);
				t->step_line = t->current_line;
			} else if(method == "stepIn") {
				t->step_mode = Debugger_thread::STEP_INTO;
				t->step_frame = t->current_frame;
				t->step_depth = parser_depth(t->current_frame);
				t->step_line = t->current_line;
			} else {
				t->step_mode = Debugger_thread::STEP_OUT;
				t->step_frame = t->current_frame;
				t->step_depth = parser_depth(t->current_frame);
				t->step_line = t->current_line;
			}
			t->stopped = false;
			t->jobs.clear();
			t->cv.notify_all();
		}
		JVal result = JVal::object();
		if(method == "continue") result.add("allThreadsContinued", JVal::boolean(false));
		ok(result);
		return true;
	}

	if(method == "pause") {
		if(!params->get("threadId")) {
			bool any = false;
			{
				std::lock_guard<std::mutex> lk(registry_m);
				any = !threads.empty();
			}
			if(!any) { err("no_active_request", "no active requests"); return true; }
		}
		int tid = (int)params->get_int("threadId", 0);
		if(tid) {
			Debugger_thread* t = find_thread(tid);
			if(!t) { err("no_such_thread", "thread not found"); return true; }
			std::lock_guard<std::mutex> lk(t->m);
			if(t->stopped) { /* already stopped: no-op */ }
			else t->pause_requested = true;
		} else {
			std::lock_guard<std::mutex> lk(registry_m);
			for(auto& p: threads) {
				Debugger_thread* t = p.second;
				std::lock_guard<std::mutex> tl(t->m);
				if(!t->stopped) t->pause_requested = true;
			}
		}
		ok(JVal::object());
		return true;
	}

	if(method == "disconnect") {
		ok(JVal::object());
		close_conn = true;
		return true;
	}

	err("unknown_method", "unknown method: " + method);
	return true;
}

Debugger_thread* debugger_attach_request(Request* r) {
	Debugger_server* s = g_debugger;
	if(!s || !s->active) return nullptr;
	std::string name;
	const Request_info& ri = r->request_info;
	if(ri.uri && *ri.uri) {
		std::string method = ri.method ? ri.method : "GET";
		name = "HTTP " + method + " " + ri.uri;
	} else if(ri.path_translated && *ri.path_translated) {
		name = std::string("console: ") + ri.path_translated;
	} else {
		name = "httpd: config";
	}
	std::lock_guard<std::mutex> lk(s->registry_m);
	int id = s->next_thread_id++;
	Debugger_thread* t = new Debugger_thread(r, id, name, s);
	s->threads[id] = t;
	s->by_request[r] = t;
	return t;
}

void debugger_detach_request(Debugger_thread* thread, Request* r) {
	if(!g_debugger || !thread) return;
	Debugger_server* s = g_debugger;
	{
		std::lock_guard<std::mutex> lk(thread->m);
		thread->stopped = false;
		thread->jobs.clear();
		thread->cv.notify_all();
	}
	std::lock_guard<std::mutex> lk(s->registry_m);
	s->threads.erase(thread->id);
	s->by_request.erase(r);
	delete thread;
}

void debugger_begin_target(Debugger_thread* thread) {
	if(thread) thread->begin_target();
}

void debugger_origin_on(Debugger_thread* thread, uint file_no, uint line, uint col) {
	if(thread) thread->on_origin(file_no, line, col);
}

#endif // PA_WITH_DEBUGGER

void debugger_activate_from_env() {
	const char* port_s = getenv("PARSER3_DEBUG_PORT");
	const char* token = getenv("PARSER3_DEBUG_TOKEN");
	const char* wait_s = getenv("PARSER3_DEBUG_WAIT");
	if(!port_s && !token && !wait_s)
		return;
#ifndef PA_WITH_DEBUGGER
	(void)port_s; (void)token; (void)wait_s;
	fprintf(stderr, "{\"error\":{\"code\":\"debugger_not_built\",\"message\":\"Parser3 was built without debugger support (build with --with-debugger)\"}}\n");
	fflush(stderr);
	exit(1);
#else
	if(!port_s || !*port_s) {
		fprintf(stderr, "{\"error\":{\"code\":\"invalid_params\",\"message\":\"PARSER3_DEBUG_PORT is required\"}}\n");
		fflush(stderr);
		exit(1);
	}
	if(!token || !*token) {
		fprintf(stderr, "{\"error\":{\"code\":\"invalid_params\",\"message\":\"PARSER3_DEBUG_TOKEN is required\"}}\n");
		fflush(stderr);
		exit(1);
	}
	char* end = nullptr;
	long port = strtol(port_s, &end, 10);
	if(!end || *end || port < 1 || port > 65535) {
		fprintf(stderr, "{\"error\":{\"code\":\"invalid_params\",\"message\":\"PARSER3_DEBUG_PORT must be 1..65535\"}}\n");
		fflush(stderr);
		exit(1);
	}
	if(g_debugger)
		return;
	g_debugger = new Debugger_server();
	bool wait = wait_s && *wait_s && strcmp(wait_s, "0") != 0;
	g_debugger->start((int)port, token, wait);
	if(wait)
		g_debugger->wait_until_configured();
#endif
}

#ifndef PA_WITH_DEBUGGER
void debugger_set_config_file(const char*) {}
#endif
