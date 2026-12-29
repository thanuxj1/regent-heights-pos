import React, { useState } from "react";
import { FaCheckCircle, FaEye, FaEyeSlash } from "react-icons/fa";
import { updateUser } from "../../services/api";

const MIN = 8;
const MAX = 72;

/** Easy to read out and to type: no 0/O or 1/l to mix up. */
function makePassword() {
  const letters = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const rnd = crypto.getRandomValues(new Uint32Array(10));
  const pick = (set, i) => set[rnd[i] % set.length];
  const word = Array.from({ length: 6 }, (_, i) => pick(letters, i)).join("");
  return word.charAt(0).toUpperCase() + word.slice(1) + [6, 7, 8, 9].map((i) => pick(digits, i)).join("");
}

const nameOf = (u) => `${u.u_fname || ""} ${u.u_lname || ""}`.trim() || u.u_email;

/**
 * One form for every password an administrator may change: their own, another
 * administrator's, or a staff member's.
 *
 * The old password is never shown, because the system does not have it: only a
 * scrambled copy is kept, which cannot be turned back. So a forgotten password
 * is replaced, and the new one is shown here once, right after it is saved.
 */
export default function ChangePasswordModal({ people, roleMap, meId, startWith, onClose }) {
  const [personId, setPersonId] = useState(String(startWith ?? people[0]?.u_id ?? ""));
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null); // { name, email, password, isMe }
  const [copied, setCopied] = useState(false);

  const isMe = (u) => Number(u.u_id) === Number(meId);
  const person = people.find((u) => String(u.u_id) === personId);

  const save = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError("");
    if (!person) { setError("Choose whose password to change."); return; }
    if (password.length < MIN) { setError(`The password must be at least ${MIN} characters.`); return; }
    if (password !== password.trim()) { setError("Take out the space at the start or the end."); return; }
    setSaving(true);
    try {
      // Only the password is sent, so nothing else on the account can change.
      await updateUser(person.u_id, { u_pw: password });
      setDone({ name: nameOf(person), email: person.u_email, password, isMe: isMe(person) });
    } catch (err) {
      setError(err?.response?.data?.message || "Could not change the password. The old one still works.");
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(done.password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div style={overlay} role="dialog" aria-modal="true" aria-label="Change password">
      <div style={box}>
        {done ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
              <FaCheckCircle size={22} color="#16A34A" />
              <h3 style={title}>Password changed</h3>
            </div>
            <p style={text}>
              {done.isMe ? "Use this the next time you sign in." : `${done.name} can sign in with this now.`}
            </p>
            <div style={shown}>
              <div style={{ fontSize: 13, color: "#64748B", overflowWrap: "anywhere" }}>{done.email}</div>
              <div style={{ fontSize: 24, fontWeight: 700, color: "#1E293B", fontFamily: "Consolas, monospace", overflowWrap: "anywhere", marginTop: 4 }}>
                {done.password}
              </div>
            </div>
            <p style={{ ...text, color: "#B45309", fontWeight: 600 }}>
              Write it down now. It cannot be shown again after you close this.
            </p>
            <div style={actions}>
              <button type="button" onClick={copy} style={ghost}>{copied ? "Copied" : "Copy password"}</button>
              <button type="button" onClick={onClose} style={primary}>Done</button>
            </div>
          </>
        ) : (
          <form onSubmit={save} autoComplete="off">
            <h3 style={{ ...title, marginBottom: 16 }}>Change password</h3>

            <label htmlFor="cp-person" style={labelStyle}>Whose password?</label>
            <select id="cp-person" value={personId} disabled={saving}
              onChange={(e) => { setPersonId(e.target.value); setError(""); }}
              style={{ ...field, marginBottom: 16 }}>
              {people.map((u) => (
                <option key={u.u_id} value={String(u.u_id)}>
                  {isMe(u) ? `My password (${nameOf(u)})` : `${nameOf(u)} (${roleMap[String(u.role_id)] || "Staff"})`}
                </option>
              ))}
            </select>

            <label htmlFor="cp-new" style={labelStyle}>New password</label>
            <div style={{ position: "relative" }}>
              <input id="cp-new" name="new-login-word" autoFocus
                type={visible ? "text" : "password"} autoComplete="new-password"
                autoCapitalize="none" spellCheck={false} maxLength={MAX}
                value={password} disabled={saving}
                onChange={(e) => { setPassword(e.target.value); setError(""); }}
                style={{ ...field, paddingRight: 44 }} />
              <button type="button" onClick={() => setVisible((v) => !v)}
                aria-label={visible ? "Hide password" : "Show password"} style={eye}>
                {visible ? <FaEyeSlash size={16} /> : <FaEye size={16} />}
              </button>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8 }}>
              <span style={{ fontSize: 13, color: "#64748B" }}>At least {MIN} characters</span>
              <button type="button" disabled={saving}
                onClick={() => { setPassword(makePassword()); setVisible(true); setError(""); }} style={link}>
                Make one for me
              </button>
            </div>

            {error && <div role="alert" style={errorStyle}>{error}</div>}

            <p style={{ ...text, margin: "16px 0 0" }}>
              Forgot the old password? It is not needed. Old passwords cannot be shown, so set a new one here.
            </p>

            <div style={actions}>
              <button type="button" onClick={onClose} disabled={saving} style={ghost}>Cancel</button>
              <button type="submit" disabled={saving} style={{ ...primary, opacity: saving ? 0.7 : 1 }}>
                {saving ? "Saving…" : "Save password"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

const overlay = {
  position: "fixed", inset: 0, background: "rgba(15, 20, 30, 0.55)",
  display: "grid", placeItems: "center", zIndex: 1200, padding: 16, overflowY: "auto",
};
const box = {
  width: "min(460px, 100%)", boxSizing: "border-box", background: "#fff",
  borderRadius: 14, padding: 24, boxShadow: "0 20px 60px rgba(0,0,0,0.28)",
};
const title = { margin: 0, fontSize: 20, fontWeight: 700, color: "#1E293B" };
const text = { margin: "0 0 14px", fontSize: 13, color: "#64748B", lineHeight: 1.55 };
const labelStyle = { display: "block", marginBottom: 6, fontSize: 14, fontWeight: 600, color: "#334155" };
const field = {
  width: "100%", height: 44, boxSizing: "border-box", border: "1px solid #CBD5E1",
  borderRadius: 9, padding: "0 12px", fontSize: 16, color: "#1E293B", background: "#fff",
};
const eye = {
  position: "absolute", right: 4, top: 4, width: 36, height: 36, border: "none",
  background: "none", color: "#64748B", cursor: "pointer", display: "grid", placeItems: "center",
};
const link = { border: "none", background: "none", color: "#0b61b5", fontWeight: 600, fontSize: 14, cursor: "pointer", padding: "6px 0" };
const shown = { background: "#F1F5F9", borderRadius: 10, padding: "14px 16px", marginBottom: 14 };
const errorStyle = { marginTop: 12, padding: "10px 12px", borderRadius: 8, background: "#FEF2F2", color: "#B91C1C", fontSize: 14 };
const actions = { display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 20 };
const ghost = { height: 42, padding: "0 18px", borderRadius: 9, border: "1px solid #CBD5E1", background: "#fff", color: "#334155", fontWeight: 600, fontSize: 14, cursor: "pointer" };
const primary = { height: 42, padding: "0 20px", borderRadius: 9, border: "none", background: "#0b61b5", color: "#fff", fontWeight: 700, fontSize: 14, cursor: "pointer" };
