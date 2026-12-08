// Service worker: shows push notifications sent by the InquiryAgent (quote ready, reminder).
self.addEventListener("push", (event) => {
  let data = { title: "Lantern Lane Studio", body: "You have an update.", url: "/" };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    // keep defaults
  }
  event.waitUntil(
    self.registration.showNotification(data.title, { body: data.body, icon: "/favicon.svg", data: { url: data.url } })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data?.url ?? "/"));
});
