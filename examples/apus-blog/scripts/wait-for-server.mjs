// Ожидание готовности httpd событийным опросом без фиксированного sleep.
const baseUrl = process.argv[2] || 'http://127.0.0.1:8080/';
const deadline = Date.now() + 15000;

async function waitForServer() {
  for (;;) {
    try {
      const response = await fetch(baseUrl, { redirect: 'manual' });
      await response.arrayBuffer();
      if (response.status >= 200 && response.status < 500) {
        return;
      }
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`httpd не ответил на ${baseUrl} за 15 секунд`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

await waitForServer();
