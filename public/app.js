const $ = selector => document.querySelector(selector);
const directory = $("#directory-results");
const search = $("#salon-search");
const dialog = $("#booking-dialog");
const bookingForm = $("#booking-form");
const bookingFields = bookingForm.elements;
const slotMessage = $("#slot-message");
const slotGrid = $("#booking-slots");
const bookingMessage = $("#booking-message");
const confirmation = $("#booking-confirmation");
const bookingSubmit = bookingForm.querySelector('button[type="submit"]');
const closeBooking = $("#booking-close");
const views = {
  home: $("#home-view"),
  owner: $("#owner-view"),
  admin: $("#admin-view")
};
const timezone = "Asia/Kolkata";
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const dateFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: timezone, weekday: "short", month: "short", day: "numeric", year: "numeric"
});

let currentView = null;
let viewRevision = 0;
let user = null;
let restoringSession = true;
let salons = [];
let directoryState = "loading";
let bookingSalon = null;
let slotRequest = null;
let bookingPending = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text, className = "button secondary", handler) {
  const node = element("button", className, text);
  node.type = "button";
  if (handler) node.addEventListener("click", handler);
  return node;
}

function link(text, destination, className = "button secondary") {
  const node = element("a", className, text);
  node.href = destination;
  return node;
}

function emptyState(title, description, action) {
  const section = element("div", "empty");
  const icon = element("span", "empty-icon");
  icon.append($("#empty-icon").content.cloneNode(true));
  section.append(icon, element("h3", "", title));
  if (description) section.append(element("p", "", description));
  if (action) section.append(action);
  return section;
}

function message(node, text, success = false) {
  node.textContent = text;
  node.hidden = !text;
  node.classList.toggle("success", Boolean(text && success));
}

function statusMessage() {
  const output = element("p", "form-message");
  output.setAttribute("role", "status");
  output.hidden = true;
  return output;
}

async function api(path, options = {}) {
  const { data, signal } = options;
  const response = await fetch(path, {
    method: data === undefined ? "GET" : "POST",
    headers: data === undefined ? undefined : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "Something went wrong. Please try again.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function displayError(error) {
  if (error instanceof TypeError || error instanceof SyntaxError) {
    return "The server couldn’t be reached. Please try again.";
  }
  return error.message || "Something went wrong. Please try again.";
}

function todayInIndia() {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts();
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return [values.year, values.month, values.day].join("-");
}

function displayDate(date) {
  return dateFormatter.format(new Date(date + "T12:00:00+05:30"));
}

function displayTime(time) {
  const [hour, minute] = time.split(":");
  const clockHour = Number(hour);
  return (clockHour % 12 || 12) + ":" + minute + (clockHour < 12 ? " am" : " pm");
}

function listSalons() {
  if (directoryState === "loading") {
    directory.replaceChildren(emptyState("Loading salons…"));
    return;
  }
  if (directoryState === "error") {
    directory.replaceChildren(emptyState("Couldn’t load salons", "Try loading the directory again.", button("Try again", "button secondary", loadSalons)));
    return;
  }
  if (!salons.length) {
    directory.replaceChildren(emptyState("No salons are listed yet", "New salons appear here after admin approval.", link("Register your salon", "#owner", "button secondary")));
    return;
  }
  const query = search.value.trim().toLowerCase();
  const results = salons.filter(salon => {
    const words = [salon.name, salon.location, ...salon.services.map(service => service.name)];
    return words.some(word => word.toLowerCase().includes(query));
  });
  if (!results.length) {
    const clear = button("Clear search", "button secondary", () => {
      search.value = "";
      search.focus();
      listSalons();
    });
    directory.replaceChildren(emptyState("No salons match your search", "Try a different salon name or location.", clear));
    return;
  }
  const cards = results.map(salon => {
    const card = element("article", "card");
    card.append(element("h3", "", salon.name), element("p", "", salon.location));
    if (salon.services.length) {
      const services = element("ul", "chip-list");
      for (const service of salon.services) {
        services.append(element("li", "chip", service.name));
      }
      const book = button("Book appointment", "button primary", () => openBooking(salon));
      book.setAttribute("aria-label", "Book an appointment at " + salon.name);
      card.append(services, book);
    } else {
      card.append(element("p", "field-message", "This salon is setting up its services."));
    }
    return card;
  });
  directory.replaceChildren(...cards);
}

let directoryRevision = 0;
async function loadSalons() {
  const revision = ++directoryRevision;
  directoryState = "loading";
  listSalons();
  try {
    const result = await api("/api/salons");
    if (revision !== directoryRevision) return;
    salons = result.salons;
    directoryState = "ready";
  } catch {
    if (revision !== directoryRevision) return;
    directoryState = "error";
  }
  listSalons();
}

function openBooking(salon) {
  bookingSalon = salon;
  bookingForm.reset();
  bookingForm.hidden = false;
  confirmation.hidden = true;
  confirmation.replaceChildren();
  $("#booking-title").textContent = salon.name;
  message(bookingMessage, "");
  const services = salon.services.map(service => {
    const label = service.name + " · " + service.duration + " min · " + currency.format(service.price);
    return new Option(label, String(service.id));
  });
  bookingFields.serviceId.replaceChildren(...services);
  bookingFields.date.min = todayInIndia();
  bookingFields.date.value = bookingFields.date.min;
  dialog.showModal();
  refreshSlots();
}

function setBookingPending(pending) {
  bookingPending = pending;
  closeBooking.disabled = pending;
  bookingFields.serviceId.disabled = pending;
  bookingFields.date.disabled = pending;
  bookingFields.customerName.disabled = pending;
  bookingFields.customerPhone.disabled = pending;
  for (const slot of slotGrid.querySelectorAll("input")) slot.disabled = pending;
  bookingSubmit.disabled = pending || !slotGrid.querySelector(":checked");
  bookingSubmit.textContent = pending ? "Confirming…" : "Confirm appointment";
}

async function refreshSlots() {
  slotRequest?.abort();
  slotGrid.replaceChildren();
  bookingSubmit.disabled = true;
  const salon = bookingSalon;
  const date = bookingFields.date.value;
  const serviceId = bookingFields.serviceId.value;
  if (!salon || !date || !serviceId || !bookingFields.date.validity.valid) {
    slotMessage.textContent = "Choose a valid date to see available times.";
    return;
  }
  slotMessage.textContent = "Checking availability…";
  const controller = new AbortController();
  slotRequest = controller;
  try {
    const query = new URLSearchParams({ serviceId, date });
    const { slots } = await api("/api/salons/" + salon.id + "/slots?" + query, { signal: controller.signal });
    if (controller.signal.aborted) return;
    slotMessage.textContent = slots.length ? "Select a time for your appointment." : "No times are available for this date. Try another day.";
    for (const time of slots) {
      const label = element("label");
      const input = element("input");
      input.type = "radio";
      input.name = "time";
      input.value = time;
      input.required = true;
      label.append(input, document.createTextNode(displayTime(time)));
      slotGrid.append(label);
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    slotMessage.textContent = displayError(error);
    slotGrid.replaceChildren(button("Try again", "button secondary", refreshSlots));
  }
}

function showConfirmation(booking) {
  bookingForm.hidden = true;
  confirmation.hidden = false;
  $("#booking-title").textContent = "Appointment confirmed";
  const heading = element("p", "", "Your visit at " + booking.salonName + " has been booked.");
  const summary = element("div", "confirmation-summary");
  summary.append(
    element("strong", "", booking.serviceName),
    element("p", "", displayDate(booking.date) + " · " + displayTime(booking.time) + " IST"),
    element("p", "muted", "Booking reference #" + booking.id)
  );
  const done = button("Done", "button primary", () => dialog.close());
  confirmation.replaceChildren(heading, summary, done);
  done.focus();
}

bookingFields.serviceId.addEventListener("change", () => {
  message(bookingMessage, "");
  refreshSlots();
});
bookingFields.date.addEventListener("change", () => {
  message(bookingMessage, "");
  refreshSlots();
});
slotGrid.addEventListener("change", () => {
  bookingSubmit.disabled = bookingPending || !slotGrid.querySelector(":checked");
});
closeBooking.addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", event => {
  if (bookingPending) event.preventDefault();
});
dialog.addEventListener("close", () => {
  slotRequest?.abort();
  bookingSalon = null;
});
bookingForm.addEventListener("submit", async event => {
  event.preventDefault();
  const selected = slotGrid.querySelector(":checked");
  if (bookingPending || !bookingSalon || !selected || !bookingForm.reportValidity()) return;
  const data = {
    salonId: bookingSalon.id,
    serviceId: Number(bookingFields.serviceId.value),
    date: bookingFields.date.value,
    time: selected.value,
    customerName: bookingFields.customerName.value.trim(),
    customerPhone: bookingFields.customerPhone.value.trim()
  };
  let updateSlots = false;
  message(bookingMessage, "");
  setBookingPending(true);
  try {
    const { booking } = await api("/api/bookings", { data });
    showConfirmation(booking);
  } catch (error) {
    message(bookingMessage, displayError(error));
    updateSlots = error.status === 409;
  } finally {
    setBookingPending(false);
    if (updateSlots) refreshSlots();
  }
});

function field(labelText, name, attributes = {}) {
  const label = element("label", "", labelText);
  const input = element("input");
  input.name = name;
  input.required = true;
  Object.assign(input, attributes);
  label.append(input);
  return label;
}

function fieldsRow(...fields) {
  const row = element("div", "form-row");
  row.append(...fields);
  return row;
}

function submitButton(label) {
  const submit = button(label, "button primary");
  submit.type = "submit";
  return submit;
}

function onSubmit(form, output, handle) {
  const submit = form.querySelector('button[type="submit"]');
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    message(output, "");
    submit.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      await handle(data);
    } catch (error) {
      message(output, displayError(error));
    } finally {
      submit.disabled = false;
      form.removeAttribute("aria-busy");
    }
  });
}

function authPanel(role) {
  const panel = element("section", "panel login-panel");
  const title = role === "admin" ? "Admin sign-in" : "Owner sign-in";
  const form = element("form", "stack");
  const output = statusMessage();
  form.append(
    field("Email", "email", { type: "email", maxLength: 254, autocomplete: "username" }),
    field("Password", "password", { type: "password", maxLength: 128, autocomplete: "current-password" }),
    output,
    submitButton("Sign in")
  );
  panel.append(element("h2", "", title), form);
  onSubmit(form, output, async data => {
    const result = await api("/api/login", { data });
    user = result.user;
    renderPortal(currentView);
  });
  return panel;
}

function registrationPanel() {
  const panel = element("section", "panel register-panel");
  const form = element("form", "stack");
  const output = statusMessage();
  form.append(
    fieldsRow(
      field("Your name", "ownerName", { maxLength: 100, autocomplete: "name" }),
      field("Salon name", "salonName", { maxLength: 120, autocomplete: "organization" })
    ),
    fieldsRow(
      field("Area or city", "location", { maxLength: 160, placeholder: "e.g. Bandra, Mumbai", autocomplete: "address-level2" }),
      field("Salon phone", "phone", { type: "tel", minLength: 7, maxLength: 30, autocomplete: "tel" })
    ),
    field("Email", "email", { type: "email", maxLength: 254, autocomplete: "email" }),
    field("Password", "password", { type: "password", minLength: 12, maxLength: 128, autocomplete: "new-password" }),
    element("p", "field-message", "Use at least 12 characters for your password."),
    output,
    submitButton("Submit for approval")
  );
  panel.append(element("h2", "", "Register your salon"), form);
  onSubmit(form, output, async data => {
    const result = await api("/api/register", { data });
    user = result.user;
    renderPortal(currentView);
  });
  return panel;
}

function signOutControls(onRefresh) {
  const row = element("div", "portal-actions");
  const output = statusMessage();
  const signOut = button("Sign out");
  signOut.addEventListener("click", async () => {
    signOut.disabled = true;
    try {
      await api("/api/logout", { data: {} });
      user = null;
      renderPortal(currentView);
    } catch (error) {
      message(output, displayError(error));
    } finally {
      signOut.disabled = false;
    }
  });
  if (onRefresh) row.append(button("Refresh", "button secondary", onRefresh));
  row.append(signOut, output);
  return row;
}

function roleMismatchView() {
  const panel = element("div", "panel stack");
  const roleLabel = user.role === "admin" ? "admin" : "salon owner";
  panel.append(
    element("p", "", "You’re signed in as a " + roleLabel + "."),
    link("Open your dashboard", "#" + user.role, "button primary"),
    signOutControls()
  );
  return panel;
}

function badge(status) {
  const approved = status === "approved";
  return element("span", "status " + (approved ? "approved" : "pending"), approved ? "Approved" : "Pending approval");
}

function serviceList(services) {
  if (!services.length) {
    return element("p", "muted", "Add a service so customers can book your salon.");
  }
  const list = element("ul", "entry-list");
  for (const service of services) {
    const entry = element("li");
    entry.append(element("strong", "", service.name), element("span", "muted", service.duration + " min · " + currency.format(service.price)));
    const actions = element("div", "stack");
    const edit = element("form", "stack");
    edit.hidden = true;
    const duration = element("select");
    duration.name = "duration";
    for (const n of [30,60,90]) duration.add(new Option(n + " min", String(n)));
    duration.value = String(service.duration);
    const output = statusMessage();
    edit.append(field("Name", "name", {value:service.name,maxLength:80,minLength:2}), duration, field("Price", "price", {type:"number",value:String(service.price),min:0,max:1000000}), output, submitButton("Save changes"));
    onSubmit(edit, output, async data => {
      await api("/api/owner/services/" + service.id, {data:{name:data.name,duration:Number(data.duration),price:Number(data.price)}});
      renderPortal("owner");
    });
    const remove = button("Deactivate", "button secondary", async () => {
      if (!confirm("Hide this service from new bookings? Existing bookings remain.")) return;
      remove.disabled = true;
      try { await api("/api/owner/services/" + service.id, {data:{active:false}}); renderPortal("owner"); }
      catch(error) { message(output, displayError(error)); edit.hidden=false; remove.disabled=false; }
    });
    actions.append(button("Edit", "button secondary", () => {edit.hidden = !edit.hidden;}), remove, edit);
    entry.append(actions);
    list.append(entry);
  }
  return list;
}

function servicesPanel(services) {
  const panel = element("section", "panel stack");
  const list = element("div");
  list.append(serviceList(services));
  const form = element("form", "stack");
  const output = statusMessage();
  const duration = element("label", "", "Duration");
  const select = element("select");
  select.name = "duration";
  for (const minutes of [30, 60, 90]) select.add(new Option(minutes + " minutes", String(minutes)));
  duration.append(select);
  form.append(
    field("Service name", "name", { minLength: 2, maxLength: 80, placeholder: "e.g. Haircut and styling" }),
    fieldsRow(duration, field("Price (₹)", "price", { type: "number", min: 0, step: 1, max: 1000000, inputMode: "numeric" })),
    output,
    submitButton("Add service")
  );
  panel.append(element("h2", "", "Services"), list, form);
  let currentServices = services;
  onSubmit(form, output, async data => {
    data.duration = Number(data.duration);
    data.price = Number(data.price);
    const { service } = await api("/api/owner/services", { data });
    currentServices = [...currentServices, service];
    list.replaceChildren(serviceList(currentServices));
    form.reset();
    message(output, service.name + " added.", true);
  });
  return panel;
}

function bookingsPanel(bookings) {
  const panel = element("section", "panel stack");
  panel.append(element("h2", "", "Appointments"));
  if (!bookings.length) {
    panel.append(element("p", "muted", "Customer bookings will appear here."));
    return panel;
  }
  const list = element("ul", "entry-list");
  for (const booking of bookings) {
    const entry = element("li");
    const details = element("div");
    const time = displayDate(booking.date) + " · " + displayTime(booking.time) + " IST";
    details.append(
      element("strong", "", booking.serviceName),
      element("p", "muted", time),
      element("p", "", booking.customerName + " · " + booking.customerPhone)
    );
    details.append(element("p", "muted", "Status: " + booking.status));
    const actions = element("div", "stack");
    actions.append(element("span", "muted", "#" + booking.id));
    if (booking.status === "confirmed") {
      const output = statusMessage();
      for (const [label,status] of [["Complete","completed"],["Cancel","cancelled"]]) {
        const action = button(label, "button secondary", async () => {
          if (!confirm(label + " this appointment?")) return;
          for (const b of actions.querySelectorAll("button")) b.disabled = true;
          try { await api("/api/owner/bookings/" + booking.id, {data:{status}}); renderPortal("owner"); }
          catch(error) { message(output,displayError(error)); for (const b of actions.querySelectorAll("button")) b.disabled=false; }
        });
        actions.append(action);
      }
      actions.append(output);
    }
    entry.append(details, actions);
    list.append(entry);
  }
  panel.append(list);
  return panel;
}

function renderOwner(target, { salon, services, bookings }) {
  const overview = element("div", "panel owner-overview");
  const salonInfo = element("div");
  salonInfo.append(element("h2", "", salon.name), element("p", "muted", salon.location), badge(salon.status));
  overview.append(salonInfo, signOutControls(() => renderPortal("owner")));
  if (salon.status !== "approved") {
    target.replaceChildren(overview, emptyState("Waiting for admin approval", "Once your salon is approved, you can add services and accept bookings."));
    return;
  }
  const content = element("div", "portal-content-grid");
  content.append(servicesPanel(services), bookingsPanel(bookings));
  const summary = element("section", "panel stack");
  summary.append(element("h2", "", "Booking overview"), element("p", "", "Today: " + bookings.filter(b => b.date === todayInIndia() && b.status !== "cancelled").length + " · Upcoming: " + bookings.filter(b => b.status === "confirmed" && b.date >= todayInIndia()).length + " · Completed: " + bookings.filter(b => b.status === "completed").length + " · Cancelled: " + bookings.filter(b => b.status === "cancelled").length));
  target.replaceChildren(overview, summary, content);
}

function adminCards(items, output) {
  const ordered = [...items].sort((a, b) => Number(a.status === "approved") - Number(b.status === "approved"));
  const list = element("div", "admin-list");
  for (const salon of ordered) {
    const card = element("article", "card");
    const status = badge(salon.status);
    card.append(
      element("h3", "", salon.name),
      element("p", "", salon.location + " · " + salon.phone),
      element("p", "", salon.ownerName + " · " + salon.email),
      status
    );
    if (salon.status === "pending") {
      const approve = button("Approve salon", "button primary");
      approve.setAttribute("aria-label", "Approve " + salon.name);
      approve.addEventListener("click", async () => {
        approve.disabled = true;
        message(output, "");
        try {
          await api("/api/admin/salons/" + salon.id + "/approve", { data: {} });
          status.replaceWith(badge("approved"));
          approve.remove();
          message(output, salon.name + " is now approved.", true);
        } catch (error) {
          message(output, displayError(error));
          approve.disabled = false;
        }
      });
      card.append(approve);
    }
    list.append(card);
  }
  return list;
}

function renderAdmin(target, { salons: registrations }) {
  const output = statusMessage();
  const controls = signOutControls(() => renderPortal("admin"));
  if (!registrations.length) {
    target.replaceChildren(controls, emptyState("No registrations yet", "When a salon owner registers, the application will appear here."));
    return;
  }
  target.replaceChildren(controls, output, adminCards(registrations, output));
}

async function renderPortal(portal) {
  const target = document.getElementById(portal + "-content");
  if (!target || currentView !== portal) return;
  const revision = ++viewRevision;
  target.className = "stack";
  if (restoringSession) {
    target.replaceChildren(emptyState("Loading dashboard…"));
    return;
  }
  if (!user) {
    if (portal === "owner") {
      const forms = element("div", "portal-content-grid");
      forms.append(authPanel("owner"), registrationPanel());
      target.replaceChildren(forms);
    } else {
      target.replaceChildren(authPanel("admin"));
    }
    return;
  }
  if (user.role !== portal) {
    target.replaceChildren(roleMismatchView());
    return;
  }
  target.replaceChildren(emptyState("Loading dashboard…"));
  const endpoints = { owner: "/api/owner", admin: "/api/admin/salons" };
  try {
    const result = await api(endpoints[portal]);
    if (revision !== viewRevision) return;
    if (portal === "owner") renderOwner(target, result);
    else renderAdmin(target, result);
  } catch (error) {
    if (revision !== viewRevision) return;
    if (error.status === 401) {
      user = null;
      renderPortal(portal);
      return;
    }
    const retry = button("Try again", "button secondary", () => renderPortal(portal));
    target.replaceChildren(emptyState("Couldn’t load your dashboard", displayError(error), retry), signOutControls());
  }
}

function navigate() {
  const hash = location.hash.slice(1);
  const next = hash === "owner" || hash === "admin" ? hash : "home";
  if (currentView !== next) {
    currentView = next;
    viewRevision++;
    for (const [name, view] of Object.entries(views)) view.hidden = name !== next;
    for (const nav of document.querySelectorAll("[data-nav]")) {
      if (nav.dataset.nav === next) nav.setAttribute("aria-current", "page");
      else nav.removeAttribute("aria-current");
    }
    if (next === "home") loadSalons();
    else renderPortal(next);
    if (hash !== "salons") window.scrollTo(0, 0);
  }
  if (hash === "salons") requestAnimationFrame(() => $("#salons").scrollIntoView());
}

search.addEventListener("input", listSalons);
$(".skip-link").addEventListener("click", event => {
  event.preventDefault();
  $("#main").focus();
});
addEventListener("hashchange", navigate);
navigate();
api("/api/me").then(result => {
  user = result.user;
}).catch(() => {
  // The sign-in form remains available if restoring a session fails.
}).finally(() => {
  restoringSession = false;
  renderPortal(currentView);
});
