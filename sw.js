// Network first, so your edits show up; the cached copy is only used when offline.
const FILES = ['./','index.html','style.css','app.js','demo.js','manifest.json','icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open('shell').then(c => c.addAll(FILES))));
self.addEventListener('fetch', e => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
