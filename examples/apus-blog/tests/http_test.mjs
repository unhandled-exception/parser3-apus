import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const baseUrl = process.env.BASE_URL;
if (!baseUrl) {
  throw new Error('BASE_URL не задан; запускайте через make test');
}

async function get(path) {
  return fetch(`${baseUrl}${path}`, { redirect: 'manual' });
}

async function postForm(path, fields) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) {
      body.set(key, String(value));
    }
  }
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
}

async function text(response) {
  return response.text();
}

function articleCount(html) {
  return (html.match(/<article class="card mb-4">/g) || []).length;
}

async function findPostId(slug) {
  const response = await get('/admin/posts');
  assert.equal(response.status, 200);
  const html = await text(response);
  const match = html.match(new RegExp(`<tr data-post-id="(\\d+)" data-slug="${slug}">`));
  assert.ok(match, `публикация ${slug} не найдена в админке`);
  return match[1];
}

test('главная страница отдаёт опубликованные публикации и статику Bootstrap', async () => {
  const response = await get('/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/html/);
  const html = await text(response);
  assert.match(html, /Как устроен PF2: модели, контроллеры и шаблоны/);
  assert.match(html, /href="\/posts\/kak-ustroen-pf2"/);
  assert.doesNotMatch(html, /Черновик: настройка CI для примеров/);
  assert.match(html, /href="\/\?page=2"/);
  assert.match(html, /href="\/\?tag=parser3"/);

  const cssPath = 'app/public/assets/bootstrap/css/bootstrap.min.css';
  const css = await get('/assets/bootstrap/css/bootstrap.min.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') || '', /text\/css/);
  const cssText = await text(css);
  assert.match(cssText, /Bootstrap/);
  assert.match(cssText, /5\.3\.3/);
  assert.match(cssText, /@charset "UTF-8";/);
  assert.match(cssText, /--bs-blue:#0d6efd/);
  assert.match(cssText, /\.row>\*/);
  assert.doesNotMatch(cssText, /&quot;|&gt;|&lt;|&amp;/);
  assert.equal(Buffer.byteLength(cssText), fs.statSync(cssPath).size, 'CSS должен отдаваться без экранирования');

  const jsPath = 'app/public/assets/bootstrap/js/bootstrap.bundle.min.js';
  const js = await get('/assets/bootstrap/js/bootstrap.bundle.min.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') || '', /javascript/);
  const jsText = await text(js);
  assert.match(jsText, /Bootstrap/);
  assert.doesNotMatch(jsText, /&quot;|&gt;|&lt;|&amp;/);
  assert.equal(Buffer.byteLength(jsText), fs.statSync(jsPath).size, 'JS должен отдаваться без экранирования');

  const appCss = await get('/assets/app.css');
  assert.equal(appCss.status, 200);
  const appCssText = await text(appCss);
  assert.match(appCssText, /\.post-body/);
  assert.match(appCssText, /\.footer\s*\{/);
});

test('шаблоны и контроллер не содержат прямых внутренних URL', () => {
  const files = [];
  const collect = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) collect(full);
      else if (/\.(p|pt)$/.test(entry.name)) files.push(full);
    }
  };
  collect('app/views');
  collect('app/controllers');

  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      source,
      /(?:href|action)="\/(?!assets\/)/,
      `${file}: прямая внутренняя ссылка должна заменяться на linkTo/linkFor`,
    );
    assert.doesNotMatch(
      source,
      /\^redirect\[/,
      `${file}: редирект должен использовать redirectTo/redirectFor`,
    );
  }
});

test('пагинация опубликованных публикаций', async () => {
  const page1 = await get('/');
  const html1 = await text(page1);
  assert.equal(articleCount(html1), 3);
  assert.match(html1, /Как устроен PF2/);

  const page2Response = await get('/?page=2');
  assert.equal(page2Response.status, 200);
  const html2 = await text(page2Response);
  assert.equal(articleCount(html2), 3);
  assert.match(html2, /Шаблоны \.pt и taint/);
  assert.doesNotMatch(html2, /Как устроен PF2: модели/);

  const clamped = await get('/?page=99');
  assert.equal(clamped.status, 200);
  const htmlClamped = await text(clamped);
  assert.equal(articleCount(htmlClamped), 3);
  assert.match(htmlClamped, /Шаблоны \.pt и taint/);
});

test('фильтр по тегу и поиск по публикациям', async () => {
  const tagged = await get('/?tag=postgresql');
  assert.equal(tagged.status, 200);
  const htmlTagged = await text(tagged);
  assert.match(htmlTagged, /PostgreSQL в локальном Docker/);
  assert.doesNotMatch(htmlTagged, /Как устроен PF2/);
  assert.equal(articleCount(htmlTagged), 1);

  const parser3 = await get('/?tag=parser3');
  assert.equal(parser3.status, 200);
  assert.equal(articleCount(await text(parser3)), 3);

  const unknownTag = await get('/?tag=no-such-tag');
  assert.equal(unknownTag.status, 200);
  assert.match(await text(unknownTag), /Публикации не найдены/);

  const found = await get('/?q=Docker');
  assert.equal(found.status, 200);
  const htmlFound = await text(found);
  assert.match(htmlFound, /PostgreSQL в локальном Docker/);
  assert.doesNotMatch(htmlFound, /Как устроен PF2/);

  const empty = await get('/?q=несуществующий-запрос');
  assert.equal(empty.status, 200);
  assert.match(await text(empty), /Публикации не найдены/);

  const sqli = await get(`/?q=${encodeURIComponent("' OR 1=1 --")}`);
  assert.equal(sqli.status, 200);
  const htmlSqli = await text(sqli);
  assert.match(htmlSqli, /Публикации не найдены/);
  assert.doesNotMatch(htmlSqli, /Внутренняя ошибка приложения/);
});

test('страница публикации, комментарии и 404 для черновика', async () => {
  const response = await get('/posts/kak-ustroen-pf2');
  assert.equal(response.status, 200);
  const html = await text(response);
  assert.match(html, /Как устроен PF2: модели, контроллеры и шаблоны/);
  assert.match(html, /Анна Смирнова/);
  assert.match(html, /Иван Петров/);
  assert.match(html, /Мария Волкова/);
  assert.match(html, /action="\/posts\/kak-ustroen-pf2\/comments"/);

  const draft = await get('/posts/chernovik-nastrojki-ci');
  assert.equal(draft.status, 404);
  assert.match(await text(draft), /Страница не найдена/);

  const missing = await get('/posts/no-such-post');
  assert.equal(missing.status, 404);
  assert.match(await text(missing), /Страница не найдена/);
});

test('создание комментария: валидация и экранирование HTML', async () => {
  const invalid = await postForm('/posts/kak-ustroen-pf2/comments', {
    authorName: '',
    body: '',
  });
  assert.equal(invalid.status, 422);
  const invalidHtml = await text(invalid);
  assert.match(invalidHtml, /Укажите имя автора комментария\./);
  assert.match(invalidHtml, /Введите текст комментария\./);
  assert.match(invalidHtml, /Как устроен PF2/);

  const payload = `Привет <script>alert("xss")</script> & O'Reilly`;
  const created = await postForm('/posts/kak-ustroen-pf2/comments', {
    authorName: 'HTTP Тестер',
    body: payload,
  });
  assert.equal(created.status, 302);
  assert.equal(created.headers.get('location'), '/posts/kak-ustroen-pf2');

  const shown = await text(await get('/posts/kak-ustroen-pf2'));
  assert.match(shown, /HTTP Тестер/);
  assert.match(shown, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.match(shown, /&amp; O&apos;Reilly/);
  assert.doesNotMatch(shown, /<script>alert\("xss"\)<\/script>/);

  const draftComment = await postForm('/posts/chernovik-nastrojki-ci/comments', {
    authorName: 'Гость',
    body: 'Текст',
  });
  assert.equal(draftComment.status, 404);

  const missingComment = await postForm('/posts/no-such-post/comments', {
    authorName: 'Гость',
    body: 'Текст',
  });
  assert.equal(missingComment.status, 404);
});

test('админка: список, форма и валидация создания', async () => {
  const list = await get('/admin/posts');
  assert.equal(list.status, 200);
  const listHtml = await text(list);
  assert.match(listHtml, /Как устроен PF2/);
  assert.match(listHtml, /Черновик: настройка CI для примеров/);
  assert.match(listHtml, /href="\/admin\/posts\/new"/);

  const form = await get('/admin/posts/new');
  assert.equal(form.status, 200);
  const formHtml = await text(form);
  assert.match(formHtml, /action="\/admin\/posts"/);
  assert.match(formHtml, /name="slug"/);
  assert.match(formHtml, /name="title"/);
  assert.match(formHtml, /name="tag_1"/);

  const invalid = await postForm('/admin/posts', {
    slug: 'Bad Slug',
    title: '',
    excerpt: 'Анонс',
    body: '',
    authorID: '999',
    status: 'weird',
  });
  assert.equal(invalid.status, 422);
  const invalidHtml = await text(invalid);
  assert.match(invalidHtml, /Slug может содержать только строчные латинские буквы, цифры и дефисы\./);
  assert.match(invalidHtml, /Укажите заголовок публикации\./);
  assert.match(invalidHtml, /Укажите текст публикации\./);
  assert.match(invalidHtml, /Выбранный автор не найден\./);
  assert.match(invalidHtml, /Некорректный статус публикации\./);

  const missingEdit = await get('/admin/posts/999/edit');
  assert.equal(missingEdit.status, 404);
  const missingDelete = await postForm('/admin/posts/999/delete', {});
  assert.equal(missingDelete.status, 404);
});

test('админка: создание, редактирование и удаление публикации', async () => {
  const title = 'HTTP тестовая <script>alert("title")</script>';
  const created = await postForm('/admin/posts', {
    slug: 'http-test-post',
    title,
    excerpt: 'Анонс HTTP публикации',
    body: 'Текст HTTP публикации <script>alert("post")</script>',
    authorID: '1',
    status: 'published',
    publishedAt: '2025-08-01 10:30',
    tag_1: '1',
    tag_3: '1',
  });
  assert.equal(created.status, 302);
  assert.equal(created.headers.get('location'), '/admin/posts');

  const firstId = await findPostId('http-test-post');
  const duplicate = await postForm('/admin/posts', {
    slug: 'http-test-post',
    title: 'Дубликат',
    excerpt: 'Анонс',
    body: 'Текст',
    authorID: '1',
    status: 'draft',
  });
  assert.equal(duplicate.status, 422);
  assert.match(await text(duplicate), /Публикация с таким slug уже существует\./);

  const detail = await get('/posts/http-test-post');
  assert.equal(detail.status, 200);
  const detailHtml = await text(detail);
  assert.match(detailHtml, /HTTP тестовая &lt;script&gt;alert\(&quot;title&quot;\)&lt;\/script&gt;/);
  assert.match(detailHtml, /Текст HTTP публикации &lt;script&gt;alert\(&quot;post&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(detailHtml, /<script>alert\("title"\)<\/script>/);
  assert.doesNotMatch(detailHtml, /<script>alert\("post"\)<\/script>/);
  assert.match(detailHtml, /href="\/\?tag=parser3"/);
  assert.match(detailHtml, /href="\/\?tag=debugger"/);

  const home = await text(await get('/'));
  assert.match(home, /HTTP тестовая/);
  assert.match(home, /&lt;script&gt;alert\(&quot;title&quot;\)&lt;\/script&gt;/);

  const editForm = await get(`/admin/posts/${firstId}/edit`);
  assert.equal(editForm.status, 200);
  const editHtml = await text(editForm);
  assert.match(editHtml, /value="http-test-post"/);
  assert.match(editHtml, /name="tag_1"[^>]*checked/);
  assert.match(editHtml, /name="tag_3"[^>]*checked/);

  const edited = await postForm('/admin/posts', {
    slug: 'http-test-edit',
    title: 'Временная публикация',
    excerpt: 'Анонс',
    body: 'Текст',
    authorID: '1',
    status: 'draft',
    tag_1: '1',
  });
  assert.equal(edited.status, 302);
  const editId = await findPostId('http-test-edit');

  const duplicateEdit = await postForm(`/admin/posts/${editId}`, {
    slug: 'kak-ustroen-pf2',
    title: 'Дубликат при редактировании',
    excerpt: 'Анонс',
    body: 'Текст',
    authorID: '1',
    status: 'draft',
  });
  assert.equal(duplicateEdit.status, 422);
  assert.match(await text(duplicateEdit), /Публикация с таким slug уже существует\./);

  const updated = await postForm(`/admin/posts/${editId}`, {
    slug: 'http-test-edit',
    title: 'Обновлённая HTTP публикация',
    excerpt: 'Обновлённый анонс',
    body: 'Обновлённый текст',
    authorID: '2',
    status: 'published',
    publishedAt: '2025-08-02 11:00',
    tag_2: '1',
  });
  assert.equal(updated.status, 302);
  assert.equal(updated.headers.get('location'), '/admin/posts');

  const updatedDetail = await get('/posts/http-test-edit');
  assert.equal(updatedDetail.status, 200);
  const updatedHtml = await text(updatedDetail);
  assert.match(updatedHtml, /Обновлённая HTTP публикация/);
  assert.match(updatedHtml, /Дмитрий Орлов/);
  assert.match(updatedHtml, /href="\/\?tag=pf2"/);
  assert.doesNotMatch(updatedHtml, /href="\/\?tag=parser3"/);

  const deleted = await postForm(`/admin/posts/${firstId}/delete`, {});
  assert.equal(deleted.status, 302);
  assert.equal(deleted.headers.get('location'), '/admin/posts');
  const adminAfterDelete = await text(await get('/admin/posts'));
  assert.doesNotMatch(adminAfterDelete, /data-slug="http-test-post"/);
  assert.equal((await get('/posts/http-test-post')).status, 404);

  const deletedEdit = await postForm(`/admin/posts/${editId}/delete`, {});
  assert.equal(deletedEdit.status, 302);
  assert.equal((await get('/posts/http-test-edit')).status, 404);
});
