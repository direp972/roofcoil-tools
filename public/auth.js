/* RoofCoil global sign-in.
   One Supabase session shared by every site page AND the Panel & Trim app served at
   /app — the session is stored under supabase-js's own localStorage key, so the app
   picks it up natively and vice versa. Include with <script src="/auth.js" defer>. */
(function () {
  const SUPA = "https://znueitseoqijhkkvdomc.supabase.co";
  const KEY = "sb_publishable_R7JBgFijjjXcYJaggpx-og_Qn4iGdAB";
  const STORE = "sb-znueitseoqijhkkvdomc-auth-token"; // supabase-js v2 default key for this project

  /* ---------- session plumbing ---------- */
  function readSession() {
    try { return JSON.parse(localStorage.getItem(STORE)); } catch (e) { return null; }
  }
  function writeSession(s) {
    if (s) localStorage.setItem(STORE, JSON.stringify(s));
    else localStorage.removeItem(STORE);
  }
  function sessionFromTokenResponse(j) {
    return {
      access_token: j.access_token,
      token_type: j.token_type || "bearer",
      expires_in: j.expires_in,
      expires_at: Number(j.expires_at) || Math.floor(Date.now() / 1000) + (Number(j.expires_in) || 3600),
      refresh_token: j.refresh_token,
      user: j.user,
    };
  }
  async function refreshIfNeeded() {
    const s = readSession();
    if (!s) return null;
    const now = Math.floor(Date.now() / 1000);
    if (s.expires_at && s.expires_at - now > 60) return s;
    if (!s.refresh_token) { writeSession(null); return null; }
    try {
      const r = await fetch(SUPA + "/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: KEY },
        body: JSON.stringify({ refresh_token: s.refresh_token }),
      });
      if (!r.ok) { writeSession(null); return null; }
      const j = await r.json();
      const ns = sessionFromTokenResponse(j);
      writeSession(ns);
      return ns;
    } catch (e) { return s; } // offline: keep whatever we had
  }

  async function signIn(email, password) {
    const r = await fetch(SUPA + "/auth/v1/token?grant_type=password", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: KEY },
      body: JSON.stringify({ email, password }),
    });
    const j = await r.json();
    if (!r.ok) return { error: j.error_description || j.msg || "Sign in failed — check your email and password." };
    writeSession(sessionFromTokenResponse(j));
    return { session: readSession() };
  }

  // Sign-up goes through the signup-email Edge Function: it creates the account unconfirmed
  // and emails Supabase's own confirmation link through the shop's Resend sender, so the
  // two-an-hour limit of Supabase's built-in mailer never applies. First sign-in happens
  // when the link is clicked — it lands back on this page with the session in the URL hash,
  // which consumeHashSession() picks up. If the function can't be reached, /auth/v1/signup
  // (Supabase's own mailer) is the fallback.
  function friendly(m) {
    m = typeof m === "string" ? m : (m && m.message) || "";
    if (/rate limit/i.test(m)) return "We're getting a lot of sign-ups right now — try again in a few minutes, or call 972-944-7963 and we'll set you up.";
    if (/not confirmed/i.test(m)) return "That email hasn't been confirmed yet — check your inbox (and spam) for the link, or send a new one:";
    return m;
  }
  function here() { return location.origin + location.pathname + location.search; }
  // Returns {ok, j} for a reply the function itself wrote, or null for anything else
  // (unreachable, a gateway page, a non-JSON body) so the caller can fall back.
  async function callSignupEmail(payload) {
    let r = null, j = null, slow = false;
    try {
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctl ? setTimeout(function () { slow = true; ctl.abort(); }, 20000) : null;
      r = await fetch(SUPA + "/functions/v1/signup-email", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: KEY },
        body: JSON.stringify(Object.assign({ redirectTo: here() }, payload)),
        signal: ctl ? ctl.signal : undefined,
      });
      if (timer) clearTimeout(timer);
      j = await r.json();
    } catch (e) { r = null; j = null; }
    // A request we gave up on may still have gone through and sent the email, so it is not
    // retried through the fallback: the person is told to look for the email first.
    if (slow) return { ok: false, j: { error: "This is taking longer than usual. If a confirmation email shows up in the next minute, use it — otherwise try again." } };
    const fromFn = j && (j.sent === true || typeof j.error === "string");
    return r && fromFn ? { ok: r.ok, j: j } : null;
  }
  // A sign-in that failed with "not confirmed" can ask for a fresh link with just the email
  // and password it already has; the function keeps the name and phone from the sign-up.
  // "Forgot password": the function emails a link to reset.html for a confirmed account, a
  // fresh confirmation link for a pending one, and a "no account" note otherwise — the same
  // answer either way, so the form can't be used to find out who is registered.
  async function requestReset(email) {
    const fn = await callSignupEmail({ email, reset: true });
    if (!fn) return { error: "Couldn't reach the server — check your connection and try again." };
    if (!fn.ok) return { error: friendly(fn.j.error) || "Couldn't send a reset link — please try again." };
    return { confirm: true };
  }
  async function resendLink(email, password) {
    const fn = await callSignupEmail({ email, password, resend: true });
    if (!fn) return { error: "Couldn't reach the server — check your connection and try again." };
    if (!fn.ok) return { error: friendly(fn.j.error) || "Couldn't send a new link — please try again." };
    return { confirm: true };
  }
  function lead(name, company, phone, email, zip) {
    // Keep the shop's lead list flowing (fire-and-forget).
    try {
      fetch(SUPA + "/rest/v1/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: KEY, Prefer: "return=minimal" },
        body: JSON.stringify({ name, company, phone, email, zip: zip || null, source: "signup" }),
      }).catch(function () {});
    } catch (e) {}
  }
  async function signUp(name, company, phone, zip, email, password) {
    const fn = await callSignupEmail({ email, password, name, company, phone, zip });
    if (fn) {
      if (!fn.ok) return { error: friendly(fn.j.error) || "Sign up failed — please try again." };
      lead(name, company, phone, email, zip);
      return { confirm: true }; // the link in the email finishes the sign-in
    }
    let r, j;
    try {
      r = await fetch(SUPA + "/auth/v1/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: KEY },
        body: JSON.stringify({ email, password, data: { name, company, phone, zip } }),
      });
      j = await r.json();
    } catch (e) { return { error: "Couldn't reach the server — check your connection and try again." }; }
    if (!r.ok) return { error: friendly(j.error_description || j.msg) || "Sign up failed — please try again." };
    lead(name, company, phone, email, zip);
    if (j.access_token && j.refresh_token && j.user) { writeSession(sessionFromTokenResponse(j)); return { session: readSession() }; }
    return { confirm: true }; // email confirmation required before first sign-in
  }

  async function signOut() {
    const s = readSession();
    writeSession(null);
    if (s) {
      try {
        await fetch(SUPA + "/auth/v1/logout", {
          method: "POST",
          headers: { apikey: KEY, Authorization: "Bearer " + s.access_token },
        });
      } catch (e) {}
    }
    location.reload();
  }

  /* ---------- per-account memory ---------- */
  const rcState = {
    cache: null,
    async load() {
      const s = await refreshIfNeeded();
      if (!s) return {};
      try {
        const r = await fetch(SUPA + "/rest/v1/member_state?select=state&user_id=eq." + s.user.id, {
          headers: { apikey: KEY, Authorization: "Bearer " + s.access_token },
        });
        const rows = await r.json();
        this.cache = (rows && rows[0] && rows[0].state) || {};
      } catch (e) { this.cache = {}; }
      return this.cache;
    },
    async merge(patch) {
      const s = await refreshIfNeeded();
      if (!s) return;
      this.cache = Object.assign({}, this.cache || {}, patch, { lastPage: location.pathname, lastSeen: new Date().toISOString() });
      try {
        await fetch(SUPA + "/rest/v1/member_state", {
          method: "POST",
          headers: {
            "Content-Type": "application/json", apikey: KEY,
            Authorization: "Bearer " + s.access_token,
            Prefer: "resolution=merge-duplicates,return=minimal",
          },
          body: JSON.stringify({ user_id: s.user.id, state: this.cache, updated_at: new Date().toISOString() }),
        });
      } catch (e) {}
    },
  };

  /* ---------- UI: header chip + modal ---------- */
  const css = document.createElement("style");
  css.textContent = `
  .rc-chip{display:inline-flex;align-items:center;gap:9px;font-family:var(--mono,monospace);font-size:10.5px;letter-spacing:.11em;text-transform:uppercase;color:#EAF1F6;background:rgba(212,175,55,.14);border:1px solid rgba(212,175,55,.5);border-radius:0;clip-path:polygon(6px 0,100% 0,100% calc(100% - 6px),calc(100% - 6px) 100%,0 100%,0 6px);padding:7px 8px 7px 13px;max-width:230px}
  .rc-chip .rc-who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-transform:none}
  .rc-chip button{font-family:inherit;font-size:9px;letter-spacing:.1em;text-transform:uppercase;border:none;border-radius:0;background:rgba(255,255,255,.14);color:#EAF1F6;padding:5px 9px;cursor:pointer;box-shadow:inset 0 1px 0 rgba(255,255,255,.18),inset 0 -2px 0 rgba(0,0,0,.28)}
  .rc-chip button:hover{background:rgba(255,255,255,.25)}
  .rc-chip a.rc-admin{font-family:inherit;font-size:9px;letter-spacing:.1em;text-transform:uppercase;border-radius:0;background:#D4AF37;color:#0B1E2C;padding:5px 9px;text-decoration:none;font-weight:700;line-height:normal;box-shadow:inset 0 1px 0 rgba(255,255,255,.5),inset 0 -2px 0 rgba(10,43,65,.35)}
  .rc-chip a.rc-admin:hover{background:#EFC94C}
  #rc-auth{position:fixed;inset:0;z-index:300;background:linear-gradient(180deg,rgba(11,30,44,.92),rgba(15,61,92,.92));display:none;align-items:center;justify-content:center;padding:20px}
  #rc-auth.on{display:flex}
  #rc-auth .card{background:#fff;border-radius:16px;max-width:430px;width:100%;padding:30px 28px;box-shadow:0 30px 80px rgba(0,0,0,.5);color:#0A2B41;font-family:var(--body,'Inter',sans-serif)}
  #rc-auth h2{font-family:var(--disp,'Oswald',sans-serif);font-size:24px;margin:0 0 6px;font-weight:700;text-transform:uppercase}
  #rc-auth .sub{font-size:13.5px;color:#4E6273;margin:0 0 18px;line-height:1.55}
  #rc-auth label{display:block;font-family:var(--mono,monospace);font-size:9.5px;letter-spacing:.13em;text-transform:uppercase;color:#8A94A6;margin:0 0 4px}
  #rc-auth input{width:100%;box-sizing:border-box;font-size:14px;padding:11px 13px;border:1px solid rgba(15,61,92,.16);border-radius:10px;background:#F6F4EE;color:#0A2B41;margin-bottom:12px;font-family:inherit}
  #rc-auth input:focus{border-color:#D4AF37;box-shadow:0 0 0 3px rgba(212,175,55,.18);outline:none}
  #rc-auth .err{color:#B3261E;background:#FDECEA;border-radius:8px;padding:9px 13px;font-size:12.5px;display:none;margin-bottom:12px}
  #rc-auth .swap{text-align:center;margin-top:14px;font-size:12.5px;color:#4E6273}
  #rc-auth .swap button{border:none;background:none;color:#A0602E;font-weight:700;cursor:pointer;font-size:12.5px;padding:0}
  #rc-auth .rc-close{position:absolute;top:14px;right:16px;border:none;background:none;color:#8A94A6;font-size:20px;cursor:pointer;display:none}
  #rc-auth .card{position:relative}
  #rc-auth.dismissable .rc-close{display:block}
  #rc-auth .rc-g{width:100%;display:flex;align-items:center;justify-content:center;gap:10px;font-family:inherit;font-size:14px;font-weight:600;color:#3c4043;background:#fff;border:1px solid #dadce0;border-radius:10px;padding:11px 13px;cursor:pointer;margin-bottom:14px}
  #rc-auth .rc-g:hover{background:#F6F4EE}
  #rc-auth .rc-g svg{flex:none}
  #rc-auth .rc-or{display:flex;align-items:center;gap:10px;margin:0 0 14px;font-family:var(--mono,monospace);font-size:9.5px;letter-spacing:.13em;text-transform:uppercase;color:#8A94A6}
  #rc-auth .rc-or span{flex:1;height:1px;background:#E7E2D6}
  #rc-auth .rc-skip{width:100%;margin-top:8px;border:none;background:none;color:#8A94A6;font-size:12.5px;cursor:pointer;font-family:inherit}`;
  document.head.appendChild(css);

  // Google sign-in is switched off in Supabase until RoofCoil has its own Google login
  // client; while it is off the button only leads to an error page.
  const SOCIAL_SIGNIN = false;

  const modal = document.createElement("div");
  modal.id = "rc-auth";
  modal.innerHTML = `
  <div class="card">
    <button class="rc-close" aria-label="Close">✕</button>
    <p style="font-family:var(--mono,monospace);font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#8A94A6;margin:0 0 10px">RoofCoil · One account, every tool</p>
    <h2 id="rc-title">Sign in</h2>
    <p class="sub" id="rc-sub">One sign-in for the whole site — colors, the finder, the Panel &amp; Trim apps, and your order history.</p>
    <div id="rc-social">
      <button type="button" class="rc-g" id="rc-google"><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>Continue with Google</button>
      <div class="rc-or"><span></span>or use email<span></span></div>
    </div>
    <div id="rc-name-co" style="display:none">
      <label>Name</label><input id="rc-name" autocomplete="name" placeholder="Your name">
      <label>Company</label><input id="rc-co" autocomplete="organization" placeholder="Company">
      <label>Phone</label><input id="rc-ph" type="tel" autocomplete="tel" inputmode="tel" placeholder="(555) 555-5555">
      <label>ZIP code <span style="color:#8A94A6;font-weight:400">— for pricing from the shop nearest you</span></label><input id="rc-zip" autocomplete="postal-code" inputmode="numeric" maxlength="5" placeholder="75001">
    </div>
    <label>Email</label><input id="rc-em" type="email" autocomplete="email" placeholder="you@company.com">
    <div id="rc-pw-wrap"><label>Password</label><input id="rc-pw" type="password" autocomplete="current-password" placeholder="••••••••"></div>
    <div class="err" id="rc-err" role="alert"></div>
    <button class="btn" style="width:100%" id="rc-go">Sign in</button>
    <div class="swap" id="rc-swap">New here? <button type="button" data-mode="up">Create a free account</button> · <button type="button" data-mode="reset">Forgot password?</button></div>
  </div>`;

  let mode = "in";
  function setMode(m) {
    mode = m;
    modal.querySelector("#rc-title").textContent = m === "in" ? "Sign in" : m === "reset" ? "Reset your password" : "Create your free account";
    modal.querySelector("#rc-sub").textContent = m === "reset"
      ? "Enter the email on your account and we'll send you a link to choose a new password."
      : "One sign-in for the whole site — colors, the finder, the Panel & Trim apps, and your order history.";
    modal.querySelector("#rc-social").style.display = SOCIAL_SIGNIN && m !== "reset" ? "" : "none";
    modal.querySelector("#rc-name-co").style.display = m === "up" ? "block" : "none";
    modal.querySelector("#rc-pw-wrap").style.display = m === "reset" ? "none" : "";
    modal.querySelector("#rc-go").textContent = m === "in" ? "Sign in" : m === "reset" ? "Send reset link" : "Create account";
    modal.querySelector("#rc-swap").innerHTML = m === "in"
      ? 'New here? <button type="button" data-mode="up">Create a free account</button> · <button type="button" data-mode="reset">Forgot password?</button>'
      : m === "reset"
      ? 'Remembered it? <button type="button" data-mode="in">Sign in</button>'
      : 'Already have an account? <button type="button" data-mode="in">Sign in</button>';
    modal.querySelector("#rc-pw").autocomplete = m === "in" ? "current-password" : "new-password";
    hideErr();
  }
  function showErr(m) { const e = modal.querySelector("#rc-err"); e.textContent = m; e.style.display = "block"; }
  function hideErr() { modal.querySelector("#rc-err").style.display = "none"; }

  function openModal(opts) {
    opts = opts || {};
    modal.classList.add("on");
    modal.classList.toggle("dismissable", !opts.blocking);
    setMode(opts.mode || "in");
    // Old preview-build members get their details carried over.
    try {
      const old = JSON.parse(localStorage.getItem("rc-member") || "null");
      if (old) {
        modal.querySelector("#rc-name").value = old.name || "";
        modal.querySelector("#rc-co").value = old.co || "";
        modal.querySelector("#rc-em").value = modal.querySelector("#rc-em").value || old.email || "";
      }
    } catch (e) {}
  }
  function closeModal() { modal.classList.remove("on"); }

  modal.addEventListener("click", function (e) {
    const swap = e.target.closest("[data-mode]");
    if (swap) { setMode(swap.dataset.mode); return; }
    if (e.target.classList.contains("rc-close")) closeModal();
  });
  modal.querySelector("#rc-go").onclick = async function () {
    hideErr();
    const em = modal.querySelector("#rc-em").value.trim();
    const pw = modal.querySelector("#rc-pw").value;
    if (!/.+@.+\..+/.test(em)) { showErr("Enter a valid email."); return; }
    if (mode !== "reset" && pw.length < 6) { showErr("Password needs at least 6 characters."); return; }
    const btn = this; btn.disabled = true; btn.textContent = "One moment…";
    let res;
    if (mode === "in") res = await signIn(em, pw);
    else if (mode === "reset") res = await requestReset(em);
    else {
      const name = modal.querySelector("#rc-name").value.trim();
      const ph = modal.querySelector("#rc-ph").value.trim();
      if (!name) { btn.disabled = false; setMode("up"); showErr("Name is required."); return; }
      if (ph.replace(/\D/g, "").length < 10) { btn.disabled = false; setMode("up"); showErr("A phone number is required so the shop can reach you about orders."); return; }
      const zip = modal.querySelector("#rc-zip").value.trim();
      if (!/^\d{5}$/.test(zip)) { btn.disabled = false; setMode("up"); showErr("A 5-digit ZIP code is required so we can show pricing from the shop nearest you."); return; }
      res = await signUp(name, modal.querySelector("#rc-co").value.trim(), ph, zip, em, pw);
    }
    btn.disabled = false; setMode(mode);
    if (res.error) {
      showErr(friendly(res.error));
      if (mode === "in" && /not confirmed/i.test(res.error)) offerResend(em, pw);
      return;
    }
    if (res.confirm) { showConfirmSent(em, mode === "reset"); return; }
    localStorage.removeItem("rc-member");
    location.reload();
  };
  function showConfirmSent(em, isReset) {
    var title = modal.querySelector("#rc-title");
    title.textContent = "Check your email";
    modal.querySelector("#rc-sub").textContent = isReset
      ? "We sent an email to " + em + ". If that address has an account, it has a link to choose a new password. If it doesn't, it tells you how to create one. Check your spam folder if it doesn't show up in a minute."
      : "We sent an email to " + em + ". If you're new, it has a link that confirms your account and signs you in right here. If you already have an account, it tells you how to sign in. Check your spam folder if it doesn't show up in a minute.";
    hideErr();
    setModeAfterConfirm();
    title.setAttribute("tabindex", "-1");
    title.focus();
  }
  function setModeAfterConfirm() {
    modal.querySelector("#rc-name-co").style.display = "none";
    modal.querySelector("#rc-pw-wrap").style.display = "";
    modal.querySelector("#rc-social").style.display = SOCIAL_SIGNIN ? "" : "none";
    modal.querySelector("#rc-swap").innerHTML = 'New here? <button type="button" data-mode="up">Create a free account</button> · <button type="button" data-mode="reset">Forgot password?</button>';
    modal.querySelector("#rc-go").textContent = "Sign in";
    mode = "in";
  }
  // Adds a "Send a new link" button under the "not confirmed" message.
  function offerResend(em, pw) {
    const err = modal.querySelector("#rc-err");
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Send a new link";
    b.style.cssText = "display:block;margin-top:8px;border:none;border-radius:8px;background:#0F3D5C;color:#fff;font-weight:700;font-size:12.5px;padding:8px 12px;cursor:pointer;font-family:inherit";
    b.onclick = async function () {
      b.disabled = true; b.textContent = "Sending…";
      const r = await resendLink(em, pw);
      if (r.error) { showErr(r.error); offerResend(em, pw); return; }
      showConfirmSent(em);
    };
    err.appendChild(b);
  }
  // Anything from a user record that lands in innerHTML goes through this first.
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }

  /* ---------- Google sign-in ---------- */
  // Supabase runs the OAuth dance and sends the browser back to this exact page with
  // the session in the URL hash; consumeHashSession() below turns that into the same
  // stored session the email flow writes, so every page and the /app pick it up.
  modal.querySelector("#rc-google").onclick = function () {
    hideErr();
    const back = location.origin + location.pathname + location.search;
    location.href = SUPA + "/auth/v1/authorize?provider=google&redirect_to=" + encodeURIComponent(back) + "&prompt=select_account";
  };

  function cleanHash() {
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
  }
  // Handles the return leg of Google sign-in AND the landing from a confirmation /
  // magic-link email (both arrive as #access_token=…). Returns null when there is
  // nothing in the hash for us.
  async function consumeHashSession() {
    const h = location.hash || "";
    if (h.indexOf("access_token=") === -1 && h.indexOf("error=") === -1) return null;
    const p = new URLSearchParams(h.replace(/^#/, ""));
    if (p.get("error")) { cleanHash(); return { error: p.get("error_description") || p.get("error") }; }
    const at = p.get("access_token");
    if (!at) return null;
    try {
      const r = await fetch(SUPA + "/auth/v1/user", { headers: { apikey: KEY, Authorization: "Bearer " + at } });
      if (!r.ok) { cleanHash(); return null; }
      const user = await r.json();
      const ttl = parseInt(p.get("expires_in"), 10) || 3600;
      const s = {
        access_token: at,
        token_type: p.get("token_type") || "bearer",
        expires_in: ttl,
        expires_at: parseInt(p.get("expires_at"), 10) || Math.floor(Date.now() / 1000) + ttl,
        refresh_token: p.get("refresh_token"),
        user: user,
      };
      writeSession(s);
      localStorage.removeItem("rc-member");
      cleanHash();
      // A brand-new Google account should reach the shop's lead list just like an
      // email signup does (fire-and-forget).
      const brandNew = user.created_at && (Date.now() - new Date(user.created_at).getTime()) < 10 * 60 * 1000;
      const viaGoogle = !!(user.app_metadata && user.app_metadata.provider === "google");
      if (brandNew && viaGoogle) {
        const m = user.user_metadata || {};
        try {
          fetch(SUPA + "/rest/v1/leads", {
            method: "POST",
            headers: { "Content-Type": "application/json", apikey: KEY, Prefer: "return=minimal" },
            body: JSON.stringify({ name: m.full_name || m.name || "", company: "", phone: "", email: user.email, source: "google" }),
          }).catch(function () {});
        } catch (e) {}
      }
      return { session: s, fresh: true };
    } catch (e) { cleanHash(); return null; }
  }

  // Google doesn't give us a phone number or a ZIP code; the shop needs the phone to reach
  // people about orders and the ZIP picks the shop nearest them — ask once after the first
  // Google sign-in (skippable). Whatever is already known is filled in.
  function askForPhone(session) {
    const card = modal.querySelector(".card");
    const m = (session.user && session.user.user_metadata) || {};
    modal.classList.add("on");
    modal.classList.remove("dismissable");
    card.innerHTML =
      '<p style="font-family:var(--mono,monospace);font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#8A94A6;margin:0 0 10px">RoofCoil · One last thing</p>' +
      '<h2>Welcome' + (m.name ? ", " + esc(m.name.split(" ")[0]) : "") + '</h2>' +
      '<p class="sub">A phone number so the shop can reach you about orders, and your ZIP code for pricing from the shop nearest you.</p>' +
      '<label>Phone</label><input id="rc-ph2" type="tel" autocomplete="tel" inputmode="tel" placeholder="(555) 555-5555" value="' + esc(m.phone || "") + '">' +
      '<label>ZIP code</label><input id="rc-zip2" autocomplete="postal-code" inputmode="numeric" maxlength="5" placeholder="75001" value="' + esc(m.zip || "") + '">' +
      '<div class="err" id="rc-err2"></div>' +
      '<button class="btn" style="width:100%" id="rc-ph-save">Save</button>' +
      '<button type="button" class="rc-skip" id="rc-ph-skip">Skip for now</button>';
    card.querySelector("#rc-ph-skip").onclick = function () { location.reload(); };
    card.querySelector("#rc-ph-save").onclick = async function () {
      const ph = card.querySelector("#rc-ph2").value.trim();
      const zip = card.querySelector("#rc-zip2").value.trim();
      const err = card.querySelector("#rc-err2");
      if (ph.replace(/\D/g, "").length < 10) { err.textContent = "Enter a 10-digit phone number."; err.style.display = "block"; return; }
      if (!/^\d{5}$/.test(zip)) { err.textContent = "Enter your 5-digit ZIP code."; err.style.display = "block"; return; }
      this.disabled = true; this.textContent = "Saving…";
      try {
        const r = await fetch(SUPA + "/auth/v1/user", {
          method: "PUT",
          headers: { "Content-Type": "application/json", apikey: KEY, Authorization: "Bearer " + session.access_token },
          body: JSON.stringify({ data: { phone: ph, zip: zip } }),
        });
        if (r.ok) { const u = await r.json(); session.user = u; writeSession(session); }
      } catch (e) {}
      location.reload();
    };
  }

  /* ---------- wire the page ---------- */
  async function boot() {
    document.body.appendChild(modal);
    const fromHash = await consumeHashSession();
    // #signin / #signup on arrival (from the confirmation emails and the confirm page) opens
    // the box straight away for a signed-out visitor.
    const marker = /^#(signin|signup)$/.exec(location.hash || "");
    if (marker) cleanHash();
    const session = await refreshIfNeeded();
    const slot = document.querySelector("[data-auth-slot]");
    if (fromHash && fromHash.fresh && session && !(session.user.user_metadata && session.user.user_metadata.phone && /^\d{5}$/.test(session.user.user_metadata.zip || ""))) {
      askForPhone(session);
    }
    if (session) {
      const who = (session.user.user_metadata && session.user.user_metadata.name) || session.user.email;
      if (slot) {
        slot.innerHTML = '<span class="rc-chip" title="' + esc(session.user.email) + '"><span class="rc-who"><span class="rc-ico" aria-hidden="true">👤</span> <span class="rc-who-name">' + esc(who) + '</span></span><a class="rc-admin" id="rc-admin" href="/directory-admin.html" style="display:none">Admin</a><button id="rc-out">Sign out</button></span>';
        slot.querySelector("#rc-out").onclick = signOut;
        // Staff-only shortcut to the directory admin. RLS on the staff table means
        // non-staff accounts get an empty result, so the link never renders for them.
        fetch(SUPA + "/rest/v1/staff?select=id&id=eq." + session.user.id, {
          headers: { apikey: KEY, Authorization: "Bearer " + session.access_token },
        }).then(function (r) { return r.ok ? r.json() : []; }).then(function (rows) {
          // rc-staff lets the bar close the chip up (styles.css): Admin and Sign out don't shorten.
          if (rows && rows.length) { var a = slot.querySelector("#rc-admin"); if (a) { a.style.display = ""; a.closest(".rc-chip").classList.add("rc-staff"); } }
        }).catch(function () {});
      }
      document.querySelectorAll("[data-auth-open]").forEach(function (el) { el.style.display = "none"; });
      document.documentElement.setAttribute("data-signed-in", "1");
      rcState.load().then(function (st) {
        document.dispatchEvent(new CustomEvent("rc:state", { detail: st }));
      });
    } else {
      if (slot) {
        slot.innerHTML = '<a class="btn" style="cursor:pointer" id="rc-in-btn">Sign in / Sign up</a>';
        slot.querySelector("#rc-in-btn").onclick = function () { openModal({}); };
      }
      document.querySelectorAll("[data-auth-open]").forEach(function (el) {
        el.addEventListener("click", function (e) { e.preventDefault(); openModal({ mode: el.dataset.authOpen || "up" }); });
      });
      if (document.body.hasAttribute("data-auth-required")) openModal({ blocking: true });
      else if (marker) openModal({ mode: marker[1] === "signup" ? "up" : "in" });
      if (fromHash && fromHash.error) { openModal({}); showErr(fromHash.error); }
    }
    document.dispatchEvent(new CustomEvent("rc:auth", { detail: { session: session } }));
  }
  window.rcAuth = { openModal: openModal, signOut: signOut, getSession: refreshIfNeeded };
  window.rcState = rcState;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
