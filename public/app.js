// Shared helpers for all pages.

// ---------- Login state ----------
export const getToken = () => localStorage.getItem("token");
export const getUser = () => JSON.parse(localStorage.getItem("user") ?? "null");

export function saveLogin({ token, user }) {
  localStorage.setItem("token", token);
  localStorage.setItem("user", JSON.stringify(user));
}

export function logout(message) {
  localStorage.removeItem("token");
  localStorage.removeItem("user");
  if (message) setFlash(message);
  location.href = "/";
}

/** A one-time message carried to the next page (e.g. "You left the group"). */
export const setFlash = (message) => sessionStorage.setItem("flash", message);
export function takeFlash() {
  const message = sessionStorage.getItem("flash");
  sessionStorage.removeItem("flash");
  return message;
}

/** Redirects to the login page if not logged in. */
export function requireLogin() {
  if (!getToken()) location.href = "/";
}

// ---------- API ----------
/**
 * Calls the API. Throws an Error with a message that is safe to show the user:
 * the server's own message for 4xx, a friendly one for network and server failures.
 */
export async function api(path, { method = "GET", body } = {}) {
  const headers = { "Content-Type": "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error("Can't reach the server. Check that it's running and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) logout("Your session has expired. Please log in again.");
  if (res.status >= 500) throw new Error("Something went wrong on the server. Please try again.");
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

// ---------- DOM ----------
/**
 * Creates a DOM element. Text is always set via textContent, so user input
 * (names, descriptions) can never inject HTML.
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "style") node.setAttribute("style", value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node[key] = value;
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Runs an async form handler, showing any error and disabling the submit button while busy. */
export function handleForm(form, errorEl, handler) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorEl.textContent = "";
    const submit = form.querySelector('[type="submit"]') ?? document.querySelector(`[form="${form.id}"]`);
    if (submit) submit.disabled = true;
    try {
      await handler(new FormData(form));
    } catch (err) {
      errorEl.textContent = err.message;
    } finally {
      if (submit) submit.disabled = false;
    }
  });
}

export async function fillCurrencySelect(select, selected) {
  const currencies = await api("/currencies");
  select.replaceChildren(...currencies.map((c) => el("option", { value: c, selected: c === selected }, c)));
}

/** Fills the top bar with the logged-in user and a logout button. */
export function renderTopbar() {
  const user = getUser();
  const slot = document.getElementById("user-chip");
  if (!user || !slot) return;
  slot.replaceChildren(
    avatar(user, "sm"),
    el("span", { class: "small" }, user.name),
    el("button", { class: "btn btn-ghost", onclick: () => logout() }, "Log out"),
  );
}

// ---------- Modal + toast ----------
export function openModal(id) {
  const dialog = document.getElementById(id);
  dialog.querySelectorAll(".error").forEach((e) => (e.textContent = ""));
  dialog.showModal();
  dialog.querySelector("input, select")?.focus();
}

export function closeModal(id) {
  document.getElementById(id).close();
}

/** Close buttons ([data-close]) and clicking the dark backdrop close the modal. */
export function wireModals() {
  document.querySelectorAll("dialog.modal").forEach((dialog) => {
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.querySelectorAll("[data-close]").forEach((btn) => btn.addEventListener("click", () => dialog.close()));
  });
}

export function toast(message) {
  let node = document.getElementById("toast");
  if (!node) {
    node = el("div", { id: "toast", class: "toast" });
    document.body.append(node);
  }
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(node._timer);
  node._timer = setTimeout(() => node.classList.remove("show"), 2500);
}

// ---------- Money ----------
/**
 * Money arrives from the API as exact decimal strings ("120.50").
 * For "you owe / you lent" maths in the browser we use whole cents (integers),
 * so there is no floating-point error.
 */
export function toCents(amount) {
  const [whole, frac = ""] = String(amount).split(".");
  const sign = whole.startsWith("-") ? -1 : 1;
  return sign * (Math.abs(parseInt(whole, 10)) * 100 + parseInt((frac + "00").slice(0, 2), 10));
}

export const fromCents = (cents) => (cents / 100).toFixed(2);

/** "₹4,290.00", "$120.00", "€30.00" — display only. */
export function formatMoney(amount, currency) {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(amount));
}

// ---------- Visual helpers ----------
// A fixed set of distinct, readable colours (white text on all of them).
const PALETTE = ["#1cc29f", "#ff652f", "#5b6cf0", "#e0457b", "#8b5cf6", "#0ea5e9", "#f59e0b", "#14b8a6", "#ef4444", "#64748b"];

const assignedColors = new Map();

/** Gives each of these users a different palette colour (in order), e.g. the members of a group. */
export function assignColors(ids) {
  ids.forEach((id, i) => assignedColors.set(id, PALETTE[i % PALETTE.length]));
}

function colorFor(seed) {
  if (assignedColors.has(seed)) return assignedColors.get(seed);
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

export const initials = (name) =>
  // Only words that start with a letter, so "Bob (left)" gives "B", not "B(".
  name.split(/\s+/).filter((w) => /^\p{L}/u.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

export function avatar(user, size = "") {
  return el("div", { class: `avatar ${size}`, title: user.name, style: `background:${colorFor(user.id ?? user.name)}` }, initials(user.name));
}

export function groupBadge(group) {
  return el("div", { class: "group-badge", style: `background:${colorFor(group.id)}` }, initials(group.name));
}

/** Picks an emoji that matches the expense description. */
export function expenseIcon(description) {
  const d = description.toLowerCase();
  const icons = [
    [/hotel|stay|room|airbnb|hostel/, "🏨"],
    [/dinner|lunch|breakfast|food|meal|restaurant|cafe|coffee/, "🍽️"],
    [/taxi|cab|uber|bus|train|metro|car|fuel|petrol/, "🚕"],
    [/flight|plane|air/, "✈️"],
    [/drink|bar|beer|wine/, "🍹"],
    [/ticket|museum|tour|show|movie/, "🎟️"],
    [/grocer|shop|market/, "🛒"],
  ];
  return icons.find(([re]) => re.test(d))?.[1] ?? "🧾";
}

/** Parses "YYYY-MM-DD" (or a full ISO timestamp) as a local calendar day. */
export function toLocalDay(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(value);
}

/** Today as YYYY-MM-DD in the user's time zone. */
export const todayISO = () => new Date().toLocaleDateString("en-CA");

export function formatDateChip(value) {
  const date = toLocalDay(value);
  return el("div", { class: "date-chip" },
    date.toLocaleString(undefined, { month: "short" }),
    el("strong", {}, String(date.getDate())));
}

/**
 * Asks the user to confirm a destructive action in a styled modal.
 * Resolves true if they confirm.
 */
export function confirmDialog({ title, message, confirmLabel = "Delete" }) {
  return new Promise((resolve) => {
    const dialog = el("dialog", { class: "modal" },
      el("div", { class: "modal-header" }, el("h2", {}, title)),
      el("div", { class: "modal-body" }, el("p", { class: "muted" }, message)),
      el("div", { class: "modal-footer" },
        el("button", { class: "btn btn-secondary", type: "button", onclick: () => dialog.close("cancel") }, "Cancel"),
        el("button", { class: "btn btn-danger", type: "button", onclick: () => dialog.close("confirm") }, confirmLabel)));
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close("cancel"); });
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "confirm");
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
