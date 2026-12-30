// sync-nube.js
(function () {
  const firebaseConfig = {
    apiKey: "AIzaSyDh0IJDAdZf3a3rg0afiuQzIrO40ez7fuI",
    authDomain: "tienda-tangibles.firebaseapp.com",
    databaseURL: "https://tienda-tangibles-default-rtdb.firebaseio.com",
    projectId: "tienda-tangibles",
    storageBucket: "tienda-tangibles.firebasestorage.app",
    messagingSenderId: "25584005616",
    appId: "1:25584005616:web:60916a6b51dbb5bf346d35",
    measurementId: "G-3ET9QRJY3N"
  };

  if (typeof firebase === 'undefined') return;

  const isDomiApp = /domiciliario/i.test(location.pathname);
  const isStaffPanel = /panel-staff/i.test(location.pathname);
  const isStaffApp = isDomiApp || isStaffPanel;
  const fbAppName = isDomiApp ? 'mshop_domi' : (isStaffPanel ? 'mshop_staff' : '[DEFAULT]');

  let fbApp = null;
  if (fbAppName === '[DEFAULT]') {
    fbApp = (firebase.apps && firebase.apps.find(a => a.name === '[DEFAULT]')) || firebase.initializeApp(firebaseConfig);
  } else {
    fbApp = (firebase.apps && firebase.apps.find(a => a.name === fbAppName)) || firebase.initializeApp(firebaseConfig, fbAppName);
  }

  const auth = fbApp.auth();
  const rtdb = fbApp.database();
  const rootRef = rtdb.ref('tienda_v3');

  const DB_KEY = 'tienda_fisica_shared_db_v3';
  const STAFF_KEY = 'tienda_fisica_staff_v3';
  const TALENT_KEY = 'tienda_fisica_talent_v3';
  const TICKET_REQS_KEY = 'tienda_fisica_ticket_reqs_v3';
  const CREDITS_KEY = 'tienda_fisica_credits_v3';
  const EVIDENCE_IDX_KEY = 'tienda_fisica_evidence_idx_v3';
  const ROSTER_KEY = 'tienda_fisica_courier_roster_v3';
  const SETTLEMENTS_KEY = 'tienda_fisica_settlements_v3';
  const CASH_LEDGER_KEY = 'tienda_fisica_cash_ledger_v3';
  const STOCK_MOVES_KEY = 'tienda_fisica_stock_moves_v3';

  const EVIDENCE_RETENTION_DAYS = 30;
  const CREDIT_VALID_DAYS = 360;

  let activeUid = null;
  let activeStaffProfile = null;
  let privateListenersAttached = false;
  let customerListener = null;
  const attachedRefs = [];

  const encodeKey = (k) => encodeURIComponent(String(k)).replace(/\./g, '%2E');
  const decodeKey = (k) => { try { return decodeURIComponent(String(k)); } catch (e) { return String(k); } };
  const cleanForFirebase = (obj) => JSON.parse(JSON.stringify(obj));

  function formatNowStamp(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function cleanPaymentAccountsText(raw, wa) {
    let s = String(raw || '').trim();
    s = s.replace(/\s*•?\s*Bancolombia\s*Ahorros\s*:\s*\((?:Configurar|Edite)[^)]*\)/gi, '')
         .replace(/\((?:Configurar|Edite)[^)]*\)/gi, '')
         .replace(/edite\s*aqu[ií]/gi, '')
         .replace(/\s*•\s*$/, '').trim();
    if (!s) {
      const cleanPhone = String(wa || '573052746651').replace(/\D/g, '').replace(/^57/, '');
      s = `Nequi / Daviplata: ${cleanPhone}`;
    }
    return s;
  }

  function encodeProductForCloud(prod) {
    const copy = cleanForFirebase(prod || {});
    delete copy.costCop;
    delete copy.unitCost;
    delete copy.unitFloor;
    if (copy.variantStock && typeof copy.variantStock === 'object') {
      const encVs = {};
      Object.entries(copy.variantStock).forEach(([k, v]) => { encVs[encodeKey(k)] = v; });
      copy.variantStock = encVs;
    }
    return copy;
  }

  function decodeProductFromCloud(prod) {
    if (!prod || typeof prod !== 'object') return prod;
    const copy = cleanForFirebase(prod);
    if (copy.variantStock && typeof copy.variantStock === 'object') {
      const decVs = {};
      Object.entries(copy.variantStock).forEach(([k, v]) => { decVs[decodeKey(k)] = v; });
      copy.variantStock = decVs;
    }
    return copy;
  }

  function notifyLocalStorageUpdate(key) {
    try { window.dispatchEvent(new StorageEvent('storage', { key: key, url: window.location.href })); }
    catch (e) { try { window.dispatchEvent(new StorageEvent('storage', { key: key })); } catch (e2) {} }
  }

  function readLocalDb() {
    try { return JSON.parse(localStorage.getItem(DB_KEY) || '{}'); } catch (e) { return {}; }
  }

  function writeLocalDb(patch) {
    const cur = readLocalDb();
    const next = Object.assign({}, cur, patch);
    if (next.storeProfile) {
      next.storeProfile.paymentAccountsText = cleanPaymentAccountsText(next.storeProfile.paymentAccountsText, next.pricingCfg?.whatsappNumber);
    }
    const json = JSON.stringify(next);
    if (localStorage.getItem(DB_KEY) !== json) {
      localStorage.setItem(DB_KEY, json);
      notifyLocalStorageUpdate(DB_KEY);
    }
  }

  function writeLocalAux(key, value) {
    const json = JSON.stringify(value);
    if (localStorage.getItem(key) !== json) {
      localStorage.setItem(key, json);
      notifyLocalStorageUpdate(key);
    }
  }

  function listen(ref, cb) {
    const handler = ref.on('value', cb, (err) => {
      if (err && err.code !== 'PERMISSION_DENIED') console.warn('Sync warn:', err.message);
    });
    attachedRefs.push({ ref, handler });
  }

  function detachAllListeners() {
    while (attachedRefs.length) {
      const item = attachedRefs.pop();
      try { item.ref.off('value', item.handler); } catch (e) {}
    }
    if (customerListener) {
      try { customerListener.ref.off('value', customerListener.handler); } catch (e) {}
      customerListener = null;
    }
    privateListenersAttached = false;
  }

  function attachPublicListeners() {
    listen(rootRef.child('public/storeProfile'), (snap) => {
      const v = snap.val();
      if (v) writeLocalDb({ storeProfile: v });
    });
    listen(rootRef.child('public/pricingPublic'), (snap) => {
      const v = snap.val();
      if (v) {
        const cur = readLocalDb();
        writeLocalDb({ pricingCfg: Object.assign({}, cur.pricingCfg || {}, v) });
      }
    });
    listen(rootRef.child('public/products'), (snap) => {
      const val = snap.val();
      if (val) {
        const cur = readLocalDb();
        const costs = cur.__privateCosts || {};
        const list = Object.values(val).map(p => {
          const dec = decodeProductFromCloud(p);
          if (costs[dec.id]) Object.assign(dec, costs[dec.id]);
          return dec;
        });
        writeLocalDb({ products: list, __productsLoadedFromCloud: true });
      } else {
        writeLocalDb({ __productsLoadedFromCloud: true });
      }
    });
    listen(rootRef.child('public/demandTrends'), (snap) => {
      const val = snap.val();
      const cur = readLocalDb();
      const leadsMap = cur.__privateLeads || {};
      const list = val ? Object.values(val).map(t => Object.assign({}, t, { leads: leadsMap[t.id] || [] })) : [];
      writeLocalDb({ demandTrends: list });
    });
  }

  function attachCustomerUserListener(uid) {
    if (!uid) return;
    if (customerListener) {
      try { customerListener.ref.off('value', customerListener.handler); } catch (e) {}
    }
    const ref = rootRef.child('clubUsers/' + encodeKey(uid));
    const handler = ref.on('value', (snap) => {
      const val = snap.val();
      if (val) {
        const cur = readLocalDb();
        const users = Object.assign({}, cur.users || {});
        users[uid] = val;
        writeLocalDb({ users });
      }
    }, () => {});
    customerListener = { ref, handler };
  }

  async function ensureSelfRosterEntry(uid, prof) {
    if (!uid || !prof) return;
    try {
      const ref = rootRef.child('private/courierRoster/' + uid);
      const snap = await ref.once('value');
      if (!snap.exists()) {
        await ref.set(cleanForFirebase({
          uid,
          user: prof.user || '',
          name: prof.name || 'Colaborador',
          role: prof.role || 'DOMI',
          active: prof.active === true,
          shiftStatus: 'active',
          shiftNote: 'Disponible',
          updatedAt: formatNowStamp()
        }));
      }
    } catch (e) {}
  }

  async function syncRosterFromStaffDirectory(staffList) {
    if (!activeStaffProfile || activeStaffProfile.role !== 'ADMIN') return;
    try {
      const snap = await rootRef.child('private/courierRoster').once('value');
      const cur = snap.val() || {};
      const updates = {};
      let hasChanges = false;
      (staffList || []).forEach(s => {
        if (!s || !s.uid) return;
        const ex = cur[s.uid];
        if (!ex || ex.name !== s.name || ex.role !== s.role || ex.active !== s.active || ex.user !== s.user) {
          updates[s.uid] = cleanForFirebase({
            uid: s.uid,
            user: s.user || '',
            name: s.name || '',
            role: s.role || 'AUX',
            active: s.active === true,
            shiftStatus: ex?.shiftStatus || 'active',
            shiftNote: ex?.shiftNote || 'Disponible',
            updatedAt: ex?.updatedAt || formatNowStamp()
          });
          hasChanges = true;
        }
      });
      if (hasChanges) await rootRef.child('private/courierRoster').update(updates);
    } catch (e) {}
  }

  function attachPrivateStaffListeners(role) {
    if (privateListenersAttached) return;
    privateListenersAttached = true;

    listen(rootRef.child('orders'), (snap) => {
      const val = snap.val();
      writeLocalDb({ orders: val ? Object.values(val) : [], __ordersLoadedFromCloud: true });
    });
    listen(rootRef.child('private/tickets'), (snap) => {
      const val = snap.val();
      writeLocalDb({ tickets: val ? Object.values(val) : [] });
    });
    listen(rootRef.child('clubUsers'), (snap) => {
      const val = snap.val();
      const users = {};
      Object.entries(val || {}).forEach(([k, v]) => { users[decodeKey(k)] = v; });
      writeLocalDb({ users });
    });
    listen(rootRef.child('private/talentOrg'), (snap) => {
      const val = snap.val();
      if (val) writeLocalAux(TALENT_KEY, val);
    });
    listen(rootRef.child('private/courierRoster'), (snap) => {
      const val = snap.val();
      writeLocalAux(ROSTER_KEY, val ? Object.values(val) : []);
    });
    listen(rootRef.child('private/codSettlements'), (snap) => {
      const val = snap.val();
      writeLocalAux(SETTLEMENTS_KEY, val ? Object.values(val) : []);
    });

    if (role === 'ADMIN' || role === 'AUX') {
      listen(rootRef.child('ticketRequests'), (snap) => {
        const val = snap.val();
        writeLocalAux(TICKET_REQS_KEY, val ? Object.values(val) : []);
      });
      listen(rootRef.child('private/storeCredits'), (snap) => {
        const val = snap.val();
        writeLocalAux(CREDITS_KEY, val ? Object.values(val) : []);
      });
      listen(rootRef.child('private/evidenceIndex'), (snap) => {
        const val = snap.val();
        const list = val ? Object.entries(val).map(([photoKey, item]) => Object.assign({ photoKey: decodeKey(photoKey) }, item)) : [];
        writeLocalAux(EVIDENCE_IDX_KEY, list);
      });
      listen(rootRef.child('private/cashLedger'), (snap) => {
        const val = snap.val();
        writeLocalAux(CASH_LEDGER_KEY, val ? Object.values(val) : []);
      });
      listen(rootRef.child('private/stockMoves'), (snap) => {
        const val = snap.val();
        writeLocalAux(STOCK_MOVES_KEY, val ? Object.values(val) : []);
      });
      listen(rootRef.child('private/productCosts'), (snap) => {
        const costsRaw = snap.val() || {};
        const costs = {};
        Object.entries(costsRaw).forEach(([k, v]) => { costs[decodeKey(k)] = v; });
        const cur = readLocalDb();
        const prods = (cur.products || []).map(p => costs[p.id] ? Object.assign({}, p, costs[p.id]) : p);
        writeLocalDb({ __privateCosts: costs, products: prods });
      });
      listen(rootRef.child('private/trendLeads'), (snap) => {
        const raw = snap.val() || {};
        const leadsMap = {};
        Object.entries(raw).forEach(([tid, obj]) => { leadsMap[decodeKey(tid)] = Object.values(obj || {}); });
        const cur = readLocalDb();
        const trends = (cur.demandTrends || []).map(t => Object.assign({}, t, { leads: leadsMap[t.id] || [] }));
        writeLocalDb({ __privateLeads: leadsMap, demandTrends: trends });
      });
    }

    if (role === 'ADMIN') {
      listen(rootRef.child('private/adminConfig'), (snap) => {
        const v = snap.val();
        if (v) {
          const cur = readLocalDb();
          writeLocalDb({ pricingCfg: Object.assign({}, cur.pricingCfg || {}, v) });
        }
      });
      listen(rootRef.child('staffDirectory'), (snap) => {
        const val = snap.val();
        if (val) {
          const list = Object.entries(val).map(([uid, item]) => Object.assign({ uid }, item));
          writeLocalAux(STAFF_KEY, list);
          syncRosterFromStaffDirectory(list);
        }
      });
    }
  }

  attachPublicListeners();

  auth.onAuthStateChanged(async (user) => {
    if (!user) {
      activeUid = null;
      activeStaffProfile = null;
      if (!isStaffApp) {
        try { await auth.signInAnonymously(); } catch (e) { console.warn('Auth anónimo:', e.message); }
      } else {
        window.dispatchEvent(new CustomEvent('cloudsync:staffAuth', { detail: { user: null } }));
      }
      return;
    }

    activeUid = user.uid;

    if (!isStaffApp) {
      attachCustomerUserListener(user.uid);
      window.dispatchEvent(new CustomEvent('cloudsync:customerAuth', {
        detail: { uid: user.uid, isAnonymous: user.isAnonymous, displayName: user.displayName || '', email: user.email || '', phoneNumber: user.phoneNumber || '' }
      }));
      return;
    }

    if (user.isAnonymous) {
      try { await auth.signOut(); } catch (e) {}
      return;
    }

    try {
      const snap = await rootRef.child('staffDirectory/' + user.uid).once('value');
      const prof = snap.val();
      if (prof && prof.active === true) {
        activeStaffProfile = Object.assign({ uid: user.uid }, prof);
        attachPrivateStaffListeners(prof.role);
        ensureSelfRosterEntry(user.uid, activeStaffProfile);
        window.dispatchEvent(new CustomEvent('cloudsync:staffAuth', { detail: { user: activeStaffProfile } }));
      } else {
        activeStaffProfile = null;
        await auth.signOut();
        window.dispatchEvent(new CustomEvent('cloudsync:staffAuth', { detail: { user: null, error: 'Cuenta sin permisos o desactivada.' } }));
      }
    } catch (e) {
      console.warn('Error verificando staff:', e.message);
    }
  });

  async function ensureAuthUid() {
    if (auth.currentUser && auth.currentUser.uid) {
      activeUid = auth.currentUser.uid;
      return activeUid;
    }
    const c = await auth.signInAnonymously();
    activeUid = c.user.uid;
    return activeUid;
  }

  function sanitizeTicketForPublicTrack(tk) {
    if (!tk) return null;
    const rawCode = tk.bonoCode || '';
    const masked = rawCode ? ('BONO-***' + String(rawCode).slice(-3)) : (tk.bonoMasked || '');
    return cleanForFirebase({
      ticketId: tk.ticketId || '',
      status: tk.status || 'En Revisión',
      resolutionType: tk.resolutionType || 'cambio',
      shippingNote: tk.shippingNote || tk.shippingResponsibilityLabel || '',
      hasBono: !!(rawCode || tk.hasBono),
      bonoMasked: masked,
      rejectionReason: tk.rejectionReason || '',
      refundRef: tk.refundRef || '',
      createdAt: tk.createdAt || '',
      updatedAt: tk.updatedAt || formatNowStamp()
    });
  }

  function sanitizeOrderForPublicTrack(o, ownerUid) {
    return cleanForFirebase({
      orderId: o.orderId,
      paymentRef: o.paymentRef,
      ownerUid: ownerUid || o.ownerUid || '',
      createdAt: o.createdAt,
      deliveredAt: o.deliveredAt || '',
      customerFirstName: String(o.customerName || o.customerFirstName || 'Cliente').split(' ')[0],
      deliveryType: o.deliveryType,
      shippingCity: o.shippingCity || '',
      paymentMethod: o.paymentMethod || '',
      paymentStatus: o.paymentStatus || 'Por Verificar',
      paymentVerifiedAt: o.paymentVerifiedAt || '',
      paymentProof: o.paymentProof || null,
      carrier: o.carrier || '',
      trackingGuide: o.trackingGuide || '',
      status: o.status || 'Pendiente',
      packedReady: !!o.packedReady,
      packedReadyAt: o.packedReadyAt || 0,
      inCourierTransitToCarrier: !!o.inCourierTransitToCarrier,
      totalCop: o.totalCop || 0,
      discountCop: o.discountCop || 0,
      creditCode: o.creditCode || '',
      creditAmountCop: o.creditAmountCop || 0,
      isLayaway: !!o.isLayaway,
      paidCop: typeof o.paidCop === 'number' ? o.paidCop : (o.paymentStatus === 'Confirmado' ? (o.totalCop || 0) : 0),
      balanceCop: typeof o.balanceCop === 'number' ? o.balanceCop : 0,
      bundledWithOrderId: o.bundledWithOrderId || '',
      bundledWithRef: o.bundledWithRef || '',
      bundledRefs: o.bundledRefs || null,
      exchangeCount: o.exchangeCount || 0,
      hasDeliveryPhoto: !!o.deliveryPhotoKey,
      hasCarrierReceiptPhoto: !!o.carrierReceiptPhotoKey,
      activeIncidentText: o.activeIncident?.text || '',
      latestTicket: sanitizeTicketForPublicTrack(o.latestTicket),
      items: (o.items || []).map(i => ({
        productId: i.productId || '',
        sku: i.sku || '',
        name: i.name,
        variant: i.variant || '',
        qty: i.qty,
        unitPrice: i.unitPrice
      }))
    });
  }

  async function optimizeImageFile(file, opts = {}) {
    if (!file || !file.type || !file.type.startsWith('image/')) throw new Error('Archivo de imagen no válido');
    const maxEdge = opts.maxEdge || 640;
    const targetBytes = opts.targetBytes || (34 * 1024);
    const qualities = opts.qualities || [0.78, 0.68, 0.58, 0.50, 0.42];
    const origBytes = file.size;

    let bitmap = null, imgEl = null;
    if (typeof createImageBitmap === 'function') { try { bitmap = await createImageBitmap(file); } catch (e) {} }
    if (!bitmap) {
      imgEl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => { const im = new Image(); im.onload = () => resolve(im); im.onerror = reject; im.src = r.result; };
        r.onerror = reject; r.readAsDataURL(file);
      });
    }
    const src = bitmap || imgEl;
    const sw = bitmap ? bitmap.width : imgEl.naturalWidth;
    const sh = bitmap ? bitmap.height : imgEl.naturalHeight;

    const encodeEdge = (edge, qList) => {
      const scale = Math.min(1, edge / Math.max(sw, sh));
      const tw = Math.max(1, Math.round(sw * scale)), th = Math.max(1, Math.round(sh * scale));
      let cur = document.createElement('canvas'), cw = sw, ch = sh;
      cur.width = cw; cur.height = ch;
      const cctx = cur.getContext('2d'); cctx.imageSmoothingEnabled = true; cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(src, 0, 0);
      while (cw * 0.5 > tw * 1.15 && ch * 0.5 > th * 1.15) {
        const nw = Math.round(cw * 0.5), nh = Math.round(ch * 0.5);
        const nxt = document.createElement('canvas'); nxt.width = nw; nxt.height = nh;
        const nctx = nxt.getContext('2d'); nctx.imageSmoothingEnabled = true; nctx.imageSmoothingQuality = 'high';
        nctx.drawImage(cur, 0, 0, nw, nh);
        cur = nxt; cw = nw; ch = nh;
      }
      const out = document.createElement('canvas'); out.width = tw; out.height = th;
      const octx = out.getContext('2d'); octx.imageSmoothingEnabled = true; octx.imageSmoothingQuality = 'high';
      octx.drawImage(cur, 0, 0, tw, th);

      const webpOk = out.toDataURL('image/webp', 0.8).startsWith('data:image/webp');
      const mime = webpOk ? 'image/webp' : 'image/jpeg';
      let bestUrl = out.toDataURL(mime, qList[0]);
      for (const q of qList) {
        const cand = out.toDataURL(mime, q);
        bestUrl = cand;
        if (Math.round(cand.length * 0.75) <= targetBytes) break;
      }
      return { dataUrl: bestUrl, width: tw, height: th, bytes: Math.round(bestUrl.length * 0.75), mime };
    };

    let res = encodeEdge(maxEdge, qualities);
    if (res.bytes > targetBytes * 1.5) res = encodeEdge(Math.min(500, maxEdge), [0.64, 0.54, 0.44]);
    if (bitmap && bitmap.close) bitmap.close();
    const savingPct = origBytes > 0 ? Math.max(0, Math.round((1 - res.bytes / origBytes) * 100)) : 0;
    return Object.assign(res, { origBytes, savingPct });
  }

  window.CloudSync = {
    EVIDENCE_RETENTION_DAYS,
    CREDIT_VALID_DAYS,
    optimizeImageFile,
    getUid: () => activeUid,
    getAuthUser: () => auth.currentUser,
    getStaffProfile: () => activeStaffProfile,

    signInWithGoogle: async function () {
      const provider = new firebase.auth.GoogleAuthProvider();
      try {
        const res = await auth.signInWithPopup(provider);
        return { ok: true, user: res.user };
      } catch (err) {
        if (err && (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment')) {
          try { await auth.signInWithRedirect(provider); return { ok: true, redirecting: true }; } catch (e2) {}
        }
        return { ok: false, error: err?.message || 'No se pudo iniciar con Google.' };
      }
    },

    signOutCustomerAuth: async function () {
      if (customerListener) {
        try { customerListener.ref.off('value', customerListener.handler); } catch (e) {}
        customerListener = null;
      }
      await auth.signOut();
    },

    fetchClubUserOnce: async function (uid) {
      if (!uid) return null;
      try {
        const snap = await rootRef.child('clubUsers/' + encodeKey(uid)).once('value');
        return snap.val() || null;
      } catch (e) { return null; }
    },

    checkAndClaimPhoneWelcome: async function (phoneDigits) {
      const clean = String(phoneDigits || '').replace(/\D/g, '').replace(/^0+/, '');
      if (clean.length < 10) return false;
      try {
        await ensureAuthUid();
        const ref = rootRef.child('clubWelcomeClaimed/' + encodeKey(clean));
        const snap = await ref.once('value');
        if (snap.exists()) return false;
        await ref.set(Date.now());
        return true;
      } catch (e) { return false; }
    },

    // RUULETA SIMPLIFICADA: 1 ciclo = máximo 1 turno disponible (atómico, sin carreras)
    grantClubTurnOnDelivery: async function (userKey) {
      if (!userKey) return { ok: false, grantedSpin: false };
      let grantedSpin = false;
      const ref = rootRef.child('clubUsers/' + encodeKey(userKey));
      try {
        const res = await ref.transaction((cur) => {
          if (!cur) return cur;
          cur.completedPurchases = (cur.completedPurchases || 0) + 1;
          const hasTurn = (cur.spinsAvailable || 0) > 0;
          const hasBonus = (cur.activeDiscountPct || 0) > 0;
          if (!hasTurn && !hasBonus) {
            cur.spinsAvailable = 1;
            grantedSpin = true;
          } else {
            cur.spinsAvailable = hasTurn ? 1 : 0;
          }
          return cur;
        });
        return { ok: !!res.committed, grantedSpin, user: res.snapshot ? res.snapshot.val() : null };
      } catch (e) {
        return { ok: false, grantedSpin: false, error: e };
      }
    },

    signInStaff: async function (userOrEmail, password) {
      let email = String(userOrEmail || '').trim().toLowerCase();
      if (email && !email.includes('@')) email = `${email}@millonshopping.local`;
      try {
        const cred = await auth.signInWithEmailAndPassword(email, String(password || ''));
        const snap = await rootRef.child('staffDirectory/' + cred.user.uid).once('value');
        const prof = snap.val();
        if (!prof || prof.active !== true) {
          await auth.signOut();
          return { ok: false, error: 'Cuenta sin permisos o inactiva en staffDirectory.' };
        }
        activeStaffProfile = Object.assign({ uid: cred.user.uid }, prof);
        attachPrivateStaffListeners(prof.role);
        await ensureSelfRosterEntry(cred.user.uid, activeStaffProfile);
        return { ok: true, staff: activeStaffProfile };
      } catch (err) {
        return { ok: false, error: 'Usuario/correo o contraseña incorrectos.' };
      }
    },

    signOutStaff: async function () {
      detachAllListeners();
      activeStaffProfile = null;
      [DB_KEY, STAFF_KEY, TALENT_KEY, TICKET_REQS_KEY, CREDITS_KEY, EVIDENCE_IDX_KEY, ROSTER_KEY, SETTLEMENTS_KEY, CASH_LEDGER_KEY, STOCK_MOVES_KEY].forEach(k => {
        try { localStorage.removeItem(k); } catch (e) {}
      });
      await auth.signOut();
      attachPublicListeners();
    },

    createStaffAuthAccount: async function ({ name, user, email, password, role }) {
      if (!activeStaffProfile || activeStaffProfile.role !== 'ADMIN') {
        return { ok: false, error: 'Solo Gerencia (ADMIN) puede crear cuentas.' };
      }
      const cleanEmail = (email && email.includes('@')) ? email.trim().toLowerCase() : `${user.trim().toLowerCase()}@millonshopping.local`;
      const helperName = 'adminHelper_' + Date.now();
      const helperApp = firebase.initializeApp(firebaseConfig, helperName);
      try {
        const res = await helperApp.auth().createUserWithEmailAndPassword(cleanEmail, password);
        const newUid = res.user.uid;
        const cleanUser = user.trim().toLowerCase();
        const cleanName = name.trim();
        const cleanRole = role || 'AUX';
        const updates = {};
        updates['staffDirectory/' + newUid] = { user: cleanUser, email: cleanEmail, name: cleanName, role: cleanRole, active: true };
        updates['private/courierRoster/' + newUid] = { uid: newUid, user: cleanUser, name: cleanName, role: cleanRole, active: true, shiftStatus: 'active', shiftNote: 'Disponible', updatedAt: formatNowStamp() };
        await rootRef.update(updates);
        await helperApp.auth().signOut();
        return { ok: true, uid: newUid, email: cleanEmail };
      } catch (err) {
        return { ok: false, error: err.message || 'No se pudo crear la cuenta.' };
      } finally {
        try { await helperApp.delete(); } catch (e) {}
      }
    },

    toggleStaffActive: async function (uid, active) {
      if (!activeStaffProfile || activeStaffProfile.role !== 'ADMIN') return;
      const updates = {};
      updates[`staffDirectory/${uid}/active`] = !!active;
      updates[`private/courierRoster/${uid}/active`] = !!active;
      await rootRef.update(updates);
    },

    updateStaffProfile: async function (uid, { name, role }) {
      if (!activeStaffProfile || activeStaffProfile.role !== 'ADMIN') {
        return { ok: false, error: 'Solo Gerencia (ADMIN) puede editar cuentas.' };
      }
      const validRoles = ['ADMIN', 'AUX', 'DOMI'];
      if (!uid || !validRoles.includes(role)) {
        return { ok: false, error: 'Datos o rol inválidos.' };
      }
      const updates = {};
      if (name && name.trim()) {
        updates[`staffDirectory/${uid}/name`] = name.trim();
        updates[`private/courierRoster/${uid}/name`] = name.trim();
      }
      updates[`staffDirectory/${uid}/role`] = role;
      updates[`private/courierRoster/${uid}/role`] = role;
      updates[`private/courierRoster/${uid}/updatedAt`] = formatNowStamp();
      await rootRef.update(updates);
      return { ok: true };
    },

    updateCourierShift: async function (uid, { name, user, role, shiftStatus, shiftNote }) {
      const targetUid = uid || activeUid;
      if (!targetUid) return;
      const ref = rootRef.child('private/courierRoster/' + targetUid);
      const snap = await ref.once('value');
      if (snap.exists()) {
        await ref.update(cleanForFirebase({
          shiftStatus: shiftStatus || 'active',
          shiftNote: shiftNote || '',
          updatedAt: formatNowStamp()
        }));
      } else {
        await ref.set(cleanForFirebase({
          uid: targetUid,
          user: user || '',
          name: name || 'Domiciliario',
          role: role || 'DOMI',
          active: true,
          shiftStatus: shiftStatus || 'active',
          shiftNote: shiftNote || '',
          updatedAt: formatNowStamp()
        }));
      }
    },

    claimOrderAtomic: async function (orderId, courier) {
      const ref = rootRef.child('orders/' + encodeKey(orderId));
      let conflictName = '';
      const res = await ref.transaction((cur) => {
        if (!cur) return cur;
        if (cur.assignedCourierUid && cur.assignedCourierUid !== courier.uid) {
          conflictName = cur.assignedCourierName || 'otro compañero';
          return;
        }
        if (!cur.assignedCourierUid && cur.assignedCourierUser && cur.assignedCourierUser !== courier.user && cur.assignedCourierUser !== courier.uid) {
          conflictName = cur.assignedCourierName || 'otro compañero';
          return;
        }
        cur.assignedCourierUid = courier.uid;
        cur.assignedCourierUser = courier.user || courier.uid;
        cur.assignedCourierName = courier.name;
        cur.assignedAt = formatNowStamp();
        cur.handledBy = courier.name;
        if (cur.status === 'Pendiente') cur.status = 'En Preparación';
        return cur;
      });
      if (!res.committed) return { ok: false, conflictName: conflictName || 'otro compañero' };
      const val = res.snapshot.val();
      if (val && val.paymentRef) {
        await rootRef.child('orderTrack/' + encodeKey(val.paymentRef)).set(sanitizeOrderForPublicTrack(val, val.ownerUid || '')).catch(() => {});
      }
      return { ok: true, order: val };
    },

    releaseOrderAtomic: async function (orderId, courierUid) {
      const ref = rootRef.child('orders/' + encodeKey(orderId));
      const res = await ref.transaction((cur) => {
        if (!cur) return cur;
        if (cur.assignedCourierUid && cur.assignedCourierUid !== courierUid) return;
        delete cur.assignedCourierUid;
        delete cur.assignedCourierUser;
        delete cur.assignedCourierName;
        delete cur.assignedAt;
        cur.handledBy = 'Liberado';
        return cur;
      });
      if (!res.committed) return { ok: false };
      const val = res.snapshot.val();
      if (val && val.paymentRef) {
        await rootRef.child('orderTrack/' + encodeKey(val.paymentRef)).set(sanitizeOrderForPublicTrack(val, val.ownerUid || '')).catch(() => {});
      }
      return { ok: true, order: val };
    },

    claimTicketAtomic: async function (ticketId, courier) {
      const ref = rootRef.child('private/tickets/' + encodeKey(ticketId));
      let conflictName = '';
      const res = await ref.transaction((cur) => {
        if (!cur) return cur;
        if (cur.assignedCourierUid && cur.assignedCourierUid !== courier.uid) {
          conflictName = cur.assignedCourierName || 'otro compañero';
          return;
        }
        if (!cur.assignedCourierUid && cur.assignedCourierUser && cur.assignedCourierUser !== courier.user && cur.assignedCourierUser !== courier.uid) {
          conflictName = cur.assignedCourierName || 'otro compañero';
          return;
        }
        cur.assignedCourierUid = courier.uid;
        cur.assignedCourierUser = courier.user || courier.uid;
        cur.assignedCourierName = courier.name;
        cur.assignedAt = formatNowStamp();
        cur.updatedAt = formatNowStamp();
        return cur;
      });
      return res.committed ? { ok: true, ticket: res.snapshot.val() } : { ok: false, conflictName: conflictName || 'otro compañero' };
    },

    releaseTicketAtomic: async function (ticketId, courierUid) {
      const ref = rootRef.child('private/tickets/' + encodeKey(ticketId));
      const res = await ref.transaction((cur) => {
        if (!cur) return cur;
        if (cur.assignedCourierUid && cur.assignedCourierUid !== courierUid) return;
        delete cur.assignedCourierUid;
        delete cur.assignedCourierUser;
        delete cur.assignedCourierName;
        delete cur.assignedAt;
        cur.updatedAt = formatNowStamp();
        return cur;
      });
      return { ok: res.committed };
    },

    submitCodSettlement: async function (settlementObj, orderIds, ticketIds = []) {
      const sid = encodeKey(settlementObj.settlementId);
      const updates = {};
      updates['private/codSettlements/' + sid] = cleanForFirebase(settlementObj);
      (orderIds || []).forEach(oid => {
        const ok = encodeKey(oid);
        updates[`orders/${ok}/codSettlementStatus`] = 'Por Confirmar';
        updates[`orders/${ok}/codSettlementId`] = settlementObj.settlementId;
      });
      (ticketIds || []).forEach(tid => {
        const tk = encodeKey(tid);
        updates[`private/tickets/${tk}/freightSettlementStatus`] = 'Por Confirmar';
        updates[`private/tickets/${tk}/freightSettlementId`] = settlementObj.settlementId;
      });
      await rootRef.update(updates);
    },

    resolveCodSettlement: async function (settlementObj, action, { staffUid, staffName, actualReceivedCop, diffNote }) {
      if (!auth.currentUser || !activeStaffProfile || auth.currentUser.uid !== activeStaffProfile.uid) {
        throw new Error('Sesión desactualizada. Recarga e inicia sesión nuevamente.');
      }
      const sid = encodeKey(settlementObj.settlementId);
      const stamp = formatNowStamp();
      const confirmed = action === 'confirm';
      const updates = {};
      updates[`private/codSettlements/${sid}/status`] = confirmed ? 'Confirmado' : 'Rechazado';
      updates[`private/codSettlements/${sid}/confirmedByUid`] = staffUid || '';
      updates[`private/codSettlements/${sid}/confirmedByName`] = staffName || 'Staff';
      updates[`private/codSettlements/${sid}/confirmedAt`] = stamp;
      updates[`private/codSettlements/${sid}/actualReceivedCop`] = typeof actualReceivedCop === 'number' ? actualReceivedCop : (settlementObj.totalCop || 0);
      updates[`private/codSettlements/${sid}/diffNote`] = diffNote || '';

      (settlementObj.orderIds || []).forEach(oid => {
        const ok = encodeKey(oid);
        if (confirmed) {
          updates[`orders/${ok}/codSettledToStore`] = true;
          updates[`orders/${ok}/codSettlementStatus`] = 'Confirmado';
          updates[`orders/${ok}/codSettledAt`] = stamp;
          updates[`orders/${ok}/codSettledByUid`] = staffUid || '';
          updates[`orders/${ok}/codSettledByName`] = staffName || 'Staff';
        } else {
          updates[`orders/${ok}/codSettledToStore`] = false;
          updates[`orders/${ok}/codSettlementStatus`] = 'Rechazado';
          updates[`orders/${ok}/codSettlementId`] = '';
        }
      });

      (settlementObj.ticketIds || []).forEach(tid => {
        const tk = encodeKey(tid);
        if (confirmed) {
          updates[`private/tickets/${tk}/freightSettledToStore`] = true;
          updates[`private/tickets/${tk}/freightSettlementStatus`] = 'Confirmado';
          updates[`private/tickets/${tk}/freightSettledAt`] = stamp;
          updates[`private/tickets/${tk}/freightSettledByName`] = staffName || 'Staff';
        } else {
          updates[`private/tickets/${tk}/freightSettledToStore`] = false;
          updates[`private/tickets/${tk}/freightSettlementStatus`] = 'Rechazado';
          updates[`private/tickets/${tk}/freightSettlementId`] = '';
        }
      });
      await rootRef.update(updates);
    },

    pushCodSettlementRaw: async function (settlementObj) {
      if (!settlementObj || !settlementObj.settlementId) return;
      await rootRef.child('private/codSettlements/' + encodeKey(settlementObj.settlementId)).set(cleanForFirebase(settlementObj));
    },

    pushCashLedgerEntry: async function (entry) {
      if (!entry || !entry.entryId) return;
      await rootRef.child('private/cashLedger/' + encodeKey(entry.entryId)).set(cleanForFirebase(entry));
    },

    deleteCashLedgerEntry: async function (entryId) {
      if (!entryId) return;
      await rootRef.child('private/cashLedger/' + encodeKey(entryId)).set(null);
    },

    pushStockMove: async function (move) {
      if (!move || !move.moveId) return;
      await rootRef.child('private/stockMoves/' + encodeKey(move.moveId)).set(cleanForFirebase(move));
    },

    fetchOrderTrack: async function (paymentRef) {
      const cleanRef = String(paymentRef || '').trim().toUpperCase();
      if (!/^REF-PAY-\d{4,10}$/.test(cleanRef)) return null;
      await ensureAuthUid();
      try {
        const snap = await rootRef.child('orderTrack/' + encodeKey(cleanRef)).once('value');
        return snap.val() || null;
      } catch (e) { return null; }
    },

    fetchStoreCredit: async function (code) {
      const clean = String(code || '').trim().toUpperCase();
      if (!/^BONO-[A-Z0-9]{4,10}$/.test(clean)) return null;
      await ensureAuthUid();
      try {
        const snap = await rootRef.child('creditLookup/' + encodeKey(clean)).once('value');
        return snap.val() || null;
      } catch (e) { return null; }
    },

    pushStoreCredit: async function (creditObj) {
      if (!creditObj || !creditObj.code) return;
      const codeKey = encodeKey(String(creditObj.code).toUpperCase());
      const updates = {};
      updates['private/storeCredits/' + codeKey] = cleanForFirebase(creditObj);
      updates['creditLookup/' + codeKey] = cleanForFirebase({
        code: creditObj.code,
        amountCop: creditObj.amountCop || 0,
        expiresAt: creditObj.expiresAt || 0,
        status: creditObj.status || 'active',
        usedOrderId: creditObj.usedOrderId || '',
        usedAt: creditObj.usedAt || ''
      });
      await rootRef.update(updates);
    },

    reactivateStoreCredit: async function (code, note = '') {
      const clean = String(code || '').trim().toUpperCase();
      if (!clean) return;
      const cKey = encodeKey(clean);
      const updates = {};
      updates[`private/storeCredits/${cKey}/status`] = 'active';
      updates[`private/storeCredits/${cKey}/usedOrderId`] = '';
      updates[`private/storeCredits/${cKey}/usedAt`] = '';
      if (note) updates[`private/storeCredits/${cKey}/reactivatedNote`] = note;
      updates[`creditLookup/${cKey}/status`] = 'active';
      updates[`creditLookup/${cKey}/usedOrderId`] = '';
      updates[`creditLookup/${cKey}/usedAt`] = '';
      await rootRef.update(updates);
    },

    pushOrderFromCustomer: async function (fullOrder, updatedProducts, redeemedCreditCode) {
      const uid = await ensureAuthUid();
      fullOrder.ownerUid = uid;

      // Validar ANTES de descontar stock si el paquete padre aún admite anexos
      if (fullOrder.bundledWithOrderId && fullOrder.bundledWithRef) {
        const pSnap = await rootRef.child('orderTrack/' + encodeKey(fullOrder.bundledWithRef)).once('value');
        const pVal = pSnap.val();
        if (!pVal || !['Pendiente', 'En Preparación'].includes(pVal.status) || pVal.inCourierTransitToCarrier === true) {
          return { ok: false, bundleClosed: true };
        }
      }

      const byPid = {};
      (fullOrder.items || []).forEach(it => {
        if (!byPid[it.productId]) byPid[it.productId] = { name: it.name, totalQty: 0, byVariant: {} };
        const q = Math.max(1, parseInt(it.qty, 10) || 1);
        byPid[it.productId].totalQty += q;
        const pts = String(it.variant || '').split('•').map(s => s.trim());
        const vKey = `${pts[0] || ''}|${pts[1] || ''}`;
        byPid[it.productId].byVariant[vKey] = (byPid[it.productId].byVariant[vKey] || 0) + q;
      });

      const cloudSnaps = {};
      for (const [pid, req] of Object.entries(byPid)) {
        const snap = await rootRef.child('public/products/' + encodeKey(pid)).once('value');
        if (!snap.exists()) continue;
        const pData = snap.val();
        cloudSnaps[pid] = pData;
        if (pData.variantStock && typeof pData.variantStock === 'object') {
          for (const [vk, q] of Object.entries(req.byVariant)) {
            const encVk = encodeKey(vk);
            const av = typeof pData.variantStock[encVk] === 'number' ? pData.variantStock[encVk] : (typeof pData.variantStock[vk] === 'number' ? pData.variantStock[vk] : 0);
            if (av < q) return { ok: false, outOfStock: true, itemName: `${req.name} (${vk.replace('|', ' • ')})`, available: av };
          }
        } else {
          const av = parseInt(pData.stock, 10) || 0;
          if (av < req.totalQty) return { ok: false, outOfStock: true, itemName: req.name, available: av };
        }
      }

      for (const [pid, req] of Object.entries(byPid)) {
        const pData = cloudSnaps[pid];
        if (!pData) continue;
        const encPid = encodeKey(pid);
        if (pData.variantStock && typeof pData.variantStock === 'object') {
          for (const [vk, q] of Object.entries(req.byVariant)) {
            const encVk = encodeKey(vk);
            const vRef = rootRef.child(`public/products/${encPid}/variantStock/${encVk}`);
            const tx = await vRef.transaction(cur => {
              if (cur === null) return cur;
              if (typeof cur !== 'number' || cur < q) return;
              return cur - q;
            });
            if (!tx.committed) {
              return { ok: false, outOfStock: true, itemName: `${req.name} (${vk.replace('|', ' • ')})` };
            }
          }
        }
        const sRef = rootRef.child(`public/products/${encPid}/stock`);
        const sTx = await sRef.transaction(cur => {
          if (cur === null) return cur;
          if (typeof cur !== 'number' || cur < req.totalQty) return;
          return cur - req.totalQty;
        });
        if (!sTx.committed) {
          return { ok: false, outOfStock: true, itemName: req.name };
        }
      }

      const updates = {};
      updates['orders/' + encodeKey(fullOrder.orderId)] = cleanForFirebase(fullOrder);
      updates['orderTrack/' + encodeKey(fullOrder.paymentRef)] = sanitizeOrderForPublicTrack(fullOrder, uid);
      if (redeemedCreditCode) {
        const cKey = encodeKey(String(redeemedCreditCode).toUpperCase());
        updates['creditLookup/' + cKey + '/status'] = 'used';
        updates['creditLookup/' + cKey + '/usedOrderId'] = fullOrder.orderId;
        updates['creditLookup/' + cKey + '/usedAt'] = fullOrder.createdAt;
      }
      if (fullOrder.bundledWithOrderId && fullOrder.bundledWithRef) {
        const childSum = cleanForFirebase({
          orderId: fullOrder.orderId,
          paymentRef: fullOrder.paymentRef,
          createdAt: fullOrder.createdAt,
          createdTs: fullOrder.createdTs || Date.now(),
          totalCop: fullOrder.totalCop || 0
        });
        updates[`orders/${encodeKey(fullOrder.bundledWithOrderId)}/bundledRefs/${encodeKey(fullOrder.paymentRef)}`] = childSum;
        updates[`orderTrack/${encodeKey(fullOrder.bundledWithRef)}/bundledRefs/${encodeKey(fullOrder.paymentRef)}`] = childSum;
      }
      await rootRef.update(updates);
      return { ok: true };
    },

    reportPaymentProof: async function (paymentRef, orderId, proofObj) {
      const cleanProof = cleanForFirebase(proofObj);
      const updates = {};
      updates['orderTrack/' + encodeKey(paymentRef) + '/paymentProof'] = cleanProof;
      if (orderId) updates['orders/' + encodeKey(orderId) + '/paymentProof'] = cleanProof;
      await rootRef.update(updates);
    },

    cancelPendingOrderCustomer: async function (orderId, paymentRef) {
      const updates = {};
      updates['orders/' + encodeKey(orderId) + '/status'] = 'Cancelado';
      updates['orderTrack/' + encodeKey(paymentRef) + '/status'] = 'Cancelado';
      await rootRef.update(updates);
    },

    pushOrderFromStaff: async function (order) {
      if (!order || !order.orderId) return;
      const updates = {};
      updates['orders/' + encodeKey(order.orderId)] = cleanForFirebase(order);
      if (order.paymentRef) {
        updates['orderTrack/' + encodeKey(order.paymentRef)] = sanitizeOrderForPublicTrack(order, order.ownerUid || '');
      }
      await rootRef.update(updates);
    },

    uploadEvidencePhoto: async function ({ photoKey, kind, refId, orderId, paymentRef, label, dataUrl, mime, bytes, width, height, expiresAt, uploadedByName }) {
      const uid = await ensureAuthUid();
      const uploadedAt = formatNowStamp();
      const cleanKey = encodeKey(photoKey);
      const exp = typeof expiresAt === 'number' ? expiresAt : 0;
      const updates = {};
      updates['private/evidencePhotos/' + cleanKey] = cleanForFirebase({
        photoKey, kind, refId: refId || '', orderId: orderId || '', paymentRef: paymentRef || '',
        uploadedByUid: uid, uploadedByName: uploadedByName || '', uploadedAt,
        expiresAt: exp, mime: mime || 'image/webp', bytes: bytes || 0, width: width || 0, height: height || 0,
        dataUrl
      });
      updates['private/evidenceIndex/' + cleanKey] = cleanForFirebase({
        photoKey, kind, refId: refId || '', orderId: orderId || '', paymentRef: paymentRef || '',
        label: label || '', uploadedByUid: uid, uploadedByName: uploadedByName || '', uploadedAt,
        expiresAt: exp, mime: mime || 'image/webp', bytes: bytes || 0, width: width || 0, height: height || 0,
        deletedAt: ''
      });
      await rootRef.update(updates);
      return { photoKey, uploadedAt, expiresAt: exp, bytes: bytes || 0, mime: mime || 'image/webp' };
    },

    fetchEvidencePhoto: async function (photoKey) {
      if (!photoKey) return null;
      const snap = await rootRef.child('private/evidencePhotos/' + encodeKey(photoKey)).once('value');
      return snap.val() || null;
    },

    setEvidenceExpiry: async function (photoKey, expiresAt) {
      if (!photoKey) return;
      await rootRef.child('private/evidenceIndex/' + encodeKey(photoKey) + '/expiresAt').set(expiresAt || 0);
    },

    deleteEvidencePhoto: async function (photoKey, deletedReason = 'Eliminada por Admin') {
      if (!photoKey || !activeStaffProfile || activeStaffProfile.role !== 'ADMIN') return;
      const k = encodeKey(photoKey);
      const stamp = formatNowStamp();
      const updates = {};
      updates['private/evidencePhotos/' + k] = null;
      updates['private/evidenceIndex/' + k + '/deletedAt'] = stamp;
      updates['private/evidenceIndex/' + k + '/deletedReason'] = deletedReason;
      updates['private/evidenceIndex/' + k + '/bytes'] = 0;
      await rootRef.update(updates);
    },

    purgeExpiredEvidencePhotos: async function (indexList) {
      if (!activeStaffProfile || activeStaffProfile.role !== 'ADMIN') return { count: 0, freedBytes: 0 };
      const now = Date.now();
      const expired = (indexList || []).filter(item => item && !item.deletedAt && item.expiresAt > 0 && now > item.expiresAt);
      let count = 0, freedBytes = 0;
      for (const item of expired) {
        try {
          freedBytes += item.bytes || 0;
          await window.CloudSync.deleteEvidencePhoto(item.photoKey, 'Auto-eliminada (30 días cumplidos)');
          count += 1;
        } catch (e) { console.warn('Purge warn:', item.photoKey, e.message); }
      }
      return { count, freedBytes };
    },

    submitTicketRequest: async function (reqObj, evidenceOpt) {
      const uid = await ensureAuthUid();
      reqObj.ownerUid = uid;
      if (evidenceOpt && evidenceOpt.dataUrl) {
        const photoKey = `ticket_${reqObj.ticketId}`;
        await window.CloudSync.uploadEvidencePhoto({
          photoKey, kind: 'ticket', refId: reqObj.ticketId,
          orderId: reqObj.orderId || '', paymentRef: reqObj.paymentRef || '',
          label: `${reqObj.ticketId} • ${reqObj.itemName || 'Garantía/Cambio'}`,
          dataUrl: evidenceOpt.dataUrl, mime: evidenceOpt.mime, bytes: evidenceOpt.bytes,
          width: evidenceOpt.width, height: evidenceOpt.height, expiresAt: 0,
          uploadedByName: reqObj.pickupCustomerName || 'Cliente'
        });
        reqObj.evidencePhotoKey = photoKey;
        reqObj.evidencePhotoUploadedAt = formatNowStamp();
      }
      const updates = {};
      updates['ticketRequests/' + encodeKey(reqObj.ticketId)] = cleanForFirebase(reqObj);
      if (reqObj.paymentRef) {
        updates['orderTrack/' + encodeKey(reqObj.paymentRef) + '/latestTicket'] = sanitizeTicketForPublicTrack({
          ticketId: reqObj.ticketId,
          status: reqObj.status || 'Solicitado',
          resolutionType: reqObj.resolutionType || 'cambio',
          shippingNote: reqObj.shippingResponsibilityLabel || '',
          createdAt: reqObj.createdAt,
          updatedAt: reqObj.createdAt
        });
      }
      await rootRef.update(updates);
    },

    pushTicket: async function (ticket, removeFromRequests = false) {
      if (!ticket || !ticket.ticketId) return;
      const updates = {};
      updates['private/tickets/' + encodeKey(ticket.ticketId)] = cleanForFirebase(ticket);
      if (removeFromRequests) updates['ticketRequests/' + encodeKey(ticket.ticketId)] = null;
      if (ticket.paymentRef) {
        updates['orderTrack/' + encodeKey(ticket.paymentRef) + '/latestTicket'] = sanitizeTicketForPublicTrack(ticket);
      }
      await rootRef.update(updates);
    },

    pushProduct: async function (prod) {
      if (!prod || !prod.id) return;
      const updates = {};
      updates['public/products/' + encodeKey(prod.id)] = encodeProductForCloud(prod);
      updates['private/productCosts/' + encodeKey(prod.id)] = cleanForFirebase({
        costCop: prod.costCop || 0,
        tier: prod.tier || 'estandar'
      });
      await rootRef.update(updates);
    },

    pushProductStockOnly: async function (prod) {
      if (!prod || !prod.id) return;
      const updates = {};
      updates['public/products/' + encodeKey(prod.id) + '/stock'] = prod.stock;
      if (prod.variantStock && typeof prod.variantStock === 'object') {
        Object.entries(prod.variantStock).forEach(([vk, qty]) => {
          updates['public/products/' + encodeKey(prod.id) + '/variantStock/' + encodeKey(vk)] = qty;
        });
      }
      await rootRef.update(updates);
    },

    deleteProduct: async function (prodId) {
      const updates = {};
      updates['public/products/' + encodeKey(prodId)] = null;
      updates['private/productCosts/' + encodeKey(prodId)] = null;
      await rootRef.update(updates);
    },

    pushStoreProfile: async function (sp, seasonMode) {
      const cleanSp = cleanForFirebase(sp);
      cleanSp.paymentAccountsText = cleanPaymentAccountsText(cleanSp.paymentAccountsText, '');
      const updates = { 'public/storeProfile': cleanSp };
      if (seasonMode) updates['public/pricingPublic/seasonMode'] = seasonMode;
      await rootRef.update(updates);
    },

    pushPricingConfig: async function (cfg, updatedProducts) {
      const pub = cleanForFirebase({
        taxPct: cfg.taxPct, paymentGatewayPct: cfg.paymentGatewayPct,
        packagingCop: cfg.packagingCop, giftWrapFeeCop: cfg.giftWrapFeeCop,
        shipLocalCop: cfg.shipLocalCop, shipNationalCop: cfg.shipNationalCop,
        shipRemoteCop: cfg.shipRemoteCop, freeShippingThresholdCop: cfg.freeShippingThresholdCop,
        codFeeCop: cfg.codFeeCop, whatsappNumber: cfg.whatsappNumber,
        seasonMode: cfg.seasonMode || 'auto', aiProxyUrl: cfg.aiProxyUrl || ''
      });
      const updates = {
        'public/pricingPublic': pub,
        'private/adminConfig': cleanForFirebase({ whatsappWebhookUrl: cfg.whatsappWebhookUrl || '' })
      };
      (updatedProducts || []).forEach(p => {
        const encId = encodeKey(p.id);
        if (typeof p.salePrice === 'number') updates[`public/products/${encId}/salePrice`] = p.salePrice;
        if (typeof p.regularSale === 'number') updates[`public/products/${encId}/regularSale`] = p.regularSale;
      });
      await rootRef.update(updates);
    },

    pushClubUser: async function (uidOrKey, userObj) {
      const targetUid = uidOrKey || activeUid;
      if (!targetUid || !userObj) return;
      await rootRef.child('clubUsers/' + encodeKey(targetUid)).set(cleanForFirebase(userObj));
    },

    pushTrendAndLead: async function (trendPublic, newLead) {
      if (!trendPublic || !trendPublic.id) return;
      const cleanTrend = cleanForFirebase(trendPublic);
      delete cleanTrend.leads;
      const updates = {};
      updates['public/demandTrends/' + encodeKey(cleanTrend.id)] = cleanTrend;
      if (newLead) {
        const lid = 'ld_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 999);
        updates['private/trendLeads/' + encodeKey(cleanTrend.id) + '/' + lid] = cleanForFirebase(newLead);
      }
      await rootRef.update(updates);
    },

    pushTalent: async function (talentObj) {
      await rootRef.child('private/talentOrg').set(cleanForFirebase(talentObj));
    },

    restoreBackupToCloud: async function ({ db, storeCredits, codSettlements, cashLedger, stockMoves, talentOrg }, withPublicPricesFn) {
      if (!activeStaffProfile || activeStaffProfile.role !== 'ADMIN') {
        throw new Error('Solo Gerencia (ADMIN) puede restaurar respaldos en la nube.');
      }
      const updates = {};
      if (db?.storeProfile) {
        const cleanSp = cleanForFirebase(db.storeProfile);
        cleanSp.paymentAccountsText = cleanPaymentAccountsText(cleanSp.paymentAccountsText, db.pricingCfg?.whatsappNumber);
        updates['public/storeProfile'] = cleanSp;
      }
      if (db?.pricingCfg) {
        const c = db.pricingCfg;
        updates['public/pricingPublic'] = cleanForFirebase({
          taxPct: c.taxPct, paymentGatewayPct: c.paymentGatewayPct,
          packagingCop: c.packagingCop, giftWrapFeeCop: c.giftWrapFeeCop,
          shipLocalCop: c.shipLocalCop, shipNationalCop: c.shipNationalCop,
          shipRemoteCop: c.shipRemoteCop, freeShippingThresholdCop: c.freeShippingThresholdCop,
          codFeeCop: c.codFeeCop, whatsappNumber: c.whatsappNumber,
          seasonMode: c.seasonMode || 'auto', aiProxyUrl: c.aiProxyUrl || ''
        });
        updates['private/adminConfig'] = cleanForFirebase({ whatsappWebhookUrl: c.whatsappWebhookUrl || '' });
      }
      (db?.products || []).forEach(pr => {
        if (!pr?.id) return;
        const pub = typeof withPublicPricesFn === 'function' ? withPublicPricesFn(pr) : pr;
        updates['public/products/' + encodeKey(pr.id)] = encodeProductForCloud(pub);
        updates['private/productCosts/' + encodeKey(pr.id)] = cleanForFirebase({ costCop: pr.costCop || 0, tier: pr.tier || 'estandar' });
      });
      (db?.orders || []).forEach(o => {
        if (!o?.orderId) return;
        updates['orders/' + encodeKey(o.orderId)] = cleanForFirebase(o);
        if (o.paymentRef) updates['orderTrack/' + encodeKey(o.paymentRef)] = sanitizeOrderForPublicTrack(o, o.ownerUid || '');
      });
      (db?.tickets || []).forEach(t => {
        if (!t?.ticketId) return;
        updates['private/tickets/' + encodeKey(t.ticketId)] = cleanForFirebase(t);
      });
      (storeCredits || []).forEach(cr => {
        if (!cr?.code) return;
        const ck = encodeKey(String(cr.code).toUpperCase());
        updates['private/storeCredits/' + ck] = cleanForFirebase(cr);
        updates['creditLookup/' + ck] = cleanForFirebase({
          code: cr.code, amountCop: cr.amountCop || 0, expiresAt: cr.expiresAt || 0,
          status: cr.status || 'active', usedOrderId: cr.usedOrderId || '', usedAt: cr.usedAt || ''
        });
      });
      (codSettlements || []).forEach(s => {
        if (!s?.settlementId) return;
        updates['private/codSettlements/' + encodeKey(s.settlementId)] = cleanForFirebase(s);
      });
      (cashLedger || []).forEach(e => {
        if (!e?.entryId) return;
        updates['private/cashLedger/' + encodeKey(e.entryId)] = cleanForFirebase(e);
      });
      (stockMoves || []).forEach(m => {
        if (!m?.moveId) return;
        updates['private/stockMoves/' + encodeKey(m.moveId)] = cleanForFirebase(m);
      });
      if (talentOrg) {
        updates['private/talentOrg'] = cleanForFirebase(talentOrg);
      }
      await rootRef.update(updates);
    },

    seedInitialCatalogIfEmpty: async function (dbObj) {
      if (!activeStaffProfile || activeStaffProfile.role !== 'ADMIN') return;
      const snap = await rootRef.child('public/products').once('value');
      if (snap.exists()) return;
      const updates = {};
      updates['public/storeProfile'] = cleanForFirebase(dbObj.storeProfile);
      updates['public/pricingPublic'] = cleanForFirebase({
        taxPct: dbObj.pricingCfg.taxPct, paymentGatewayPct: dbObj.pricingCfg.paymentGatewayPct,
        packagingCop: dbObj.pricingCfg.packagingCop, giftWrapFeeCop: dbObj.pricingCfg.giftWrapFeeCop,
        shipLocalCop: dbObj.pricingCfg.shipLocalCop, shipNationalCop: dbObj.pricingCfg.shipNationalCop,
        shipRemoteCop: dbObj.pricingCfg.shipRemoteCop, freeShippingThresholdCop: dbObj.pricingCfg.freeShippingThresholdCop,
        codFeeCop: dbObj.pricingCfg.codFeeCop, whatsappNumber: dbObj.pricingCfg.whatsappNumber,
        seasonMode: dbObj.pricingCfg.seasonMode || 'auto', aiProxyUrl: dbObj.pricingCfg.aiProxyUrl || ''
      });
      (dbObj.products || []).forEach(p => {
        updates['public/products/' + encodeKey(p.id)] = encodeProductForCloud(p);
        updates['private/productCosts/' + encodeKey(p.id)] = { costCop: p.costCop || 40000, tier: p.tier || 'estandar' };
      });
      await rootRef.update(updates);
    }
  };
})();
