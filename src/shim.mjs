// Firebase stand-in for the claude.use() calls the booking page makes.
import { initializeApp } from "firebase/app";
import {
  getAuth, onAuthStateChanged, signInWithPopup, signOut, GoogleAuthProvider,
  connectAuthEmulator, signInWithCredential,
} from "firebase/auth";
import {
  getFirestore, connectFirestoreEmulator, collection, doc, onSnapshot, getDoc,
  getDocs, setDoc, updateDoc, deleteDoc, query, where, runTransaction,
} from "firebase/firestore";

const CFG = window.FB_CONFIG || {};
const app = initializeApp(CFG);
const auth = getAuth(app);
const fs = getFirestore(app);
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && window.FB_EMULATOR;
if (LOCAL) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(fs, "127.0.0.1", 8080);
  window.__fbTestLogin = (email) => signInWithCredential(auth, GoogleAuthProvider.credential(
    JSON.stringify({ sub: "u-" + email.replace(/\W/g, ""), email, email_verified: true })));
}

const wrapDoc = (s) => ({ id: s.id, exists: s.exists(), data: () => Object.freeze({ ...(s.data() || {}) }) });
const wrapCol = (s) => ({ docs: s.docs.map(wrapDoc), metadata: { fromCache: s.metadata.fromCache } });

function makeDoc(path) {
  const r = doc(fs, path);
  return {
    onSnapshot: (cb, err) => onSnapshot(r, (s) => cb(wrapDoc(s)), err || (() => {})),
    get: async () => wrapDoc(await getDoc(r)),
    set: (d) => setDoc(r, d),
    update: (d) => updateDoc(r, d),
    delete: () => deleteDoc(r),
    // short lock, same shape as the old acquire(): {acquired}
    acquire: ({ holder, ttlMs }) => runTransaction(fs, async (t) => {
      const s = await t.get(r); const now = Date.now(); const x = s.exists() ? s.data() : null;
      if (x && x.holder !== holder && +x.exp > now) return { acquired: false };
      t.set(r, { holder, exp: now + (ttlMs || 10000) }); return { acquired: true };
    }),
  };
}
function makeCol(path, cons = []) {
  const q = () => (cons.length ? query(collection(fs, path), ...cons) : collection(fs, path));
  return {
    onSnapshot: (cb, err) => onSnapshot(q(), (s) => cb(wrapCol(s)), err || (() => {})),
    get: async () => wrapCol(await getDocs(q())),
    where: (f, op, v) => makeCol(path, [...cons, where(f, op, v)]),
  };
}
// all-or-nothing write: fn gets get/set/update/del by path
const run = (fn) => runTransaction(fs, (t) => fn({
  get: async (p) => wrapDoc(await t.get(doc(fs, p))),
  set: (p, d) => { t.set(doc(fs, p), d); },
  update: (p, d) => { t.update(doc(fs, p), d); },
  del: (p) => { t.delete(doc(fs, p)); },
}));
const DB = { doc: makeDoc, collection: makeCol, run };

let resolveUser; const userReady = new Promise((r) => (resolveUser = r));
let first = true;
onAuthStateChanged(auth, async (u) => {
  if (!first) { location.reload(); return; }
  first = false; window.__fbEmail = (u && u.email) || ""; resolveUser(u);
});

let mgrDoc = null;
async function loadMgr(u) {
  if (!u || !u.email) return null;
  try { const s = await getDoc(doc(fs, "managers/" + u.email.toLowerCase())); mgrDoc = s.exists() ? s.data() : null; } catch (e) { mgrDoc = null; }
  if (mgrDoc) { try { await updateDoc(doc(fs, "managers/" + u.email.toLowerCase()), { lastSeen: Date.now() }); } catch (e) {} }
  return mgrDoc;
}

async function use(name) {
  const u = await userReady;
  if (name === "db") return u ? DB : null;
  if (name === "user") {
    if (!u) return null;
    await loadMgr(u);
    const email = (u.email || "").toLowerCase();
    let own = false;
    try { await getDoc(doc(fs, "ownerOnly/check")); own = true; } catch (e) { own = false; }
    return {
      isOwner: async () => own,
      canEdit: async () => own,
      can: async (k) => (k === "data.write" ? (own || !!mgrDoc) : null),
      id: async () => u.uid,
      email: () => email,
      manager: () => mgrDoc,
    };
  }
  if (name === "downloads") return {
    save: async ({ filename, data }) => {
      const b = data instanceof Blob ? data : new Blob([data]);
      const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = filename;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
  };
  return null;
}

window.claude = Object.freeze({ use });
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" }); // always show Google's account chooser
window.fbAuth = Object.freeze({
  signIn: () => signInWithPopup(auth, provider).catch((e) => {
    if (e && e.code === "auth/popup-blocked") alert("เบราว์เซอร์บล็อกหน้าต่าง Login กรุณาอนุญาต pop-up แล้วลองใหม่");
  }),
  signOut: () => signOut(auth),
  current: () => auth.currentUser,
  ready: userReady,
});
