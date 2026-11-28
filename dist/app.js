const form = document.querySelector("#session-form");
const list = document.querySelector("#sessions");
const status = document.querySelector("#status");
const dateField = document.querySelector("#date");
const storageKey = "rock-strength-sessions-v1";
const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

const today = new Date();
const localToday = new Date(today.getTime() - today.getTimezoneOffset() * 60000)
  .toISOString().slice(0, 10);
dateField.value = localToday;
dateField.max = localToday;

let sessions = [];
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (Array.isArray(saved)) sessions = saved;
} catch {
  status.textContent = "Saved workouts could not be loaded.";
}

function render() {
  list.replaceChildren();
  for (const session of sessions) {
    const row = document.createElement("li");
    const description = document.createElement("span");
    description.textContent = session.routine + " · " + formatter.format(new Date(session.date)) + " · " + session.minutes + " min";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", "Remove " + description.textContent);
    remove.addEventListener("click", () => {
      if (save(sessions.filter(entry => entry !== session), "Workout removed.")) {
        (list.querySelector("button") ?? form.querySelector("select")).focus();
      }
    });
    row.append(description, remove);
    list.append(row);
  }
}

function save(next, message) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    status.textContent = "This browser could not save your changes.";
    return false;
  }
  sessions = next;
  render();
  status.textContent = message;
  return true;
}

form.addEventListener("submit", event => {
  event.preventDefault();
  const fields = new FormData(form);
  const session = {
    routine: fields.get("routine"),
    date: fields.get("date"),
    minutes: Number(fields.get("minutes"))
  };
  const next = [session, ...sessions].sort((a, b) => b.date.localeCompare(a.date));
  if (save(next, "Workout saved.")) {
    form.reset();
    dateField.value = localToday;
  }
});
render();
