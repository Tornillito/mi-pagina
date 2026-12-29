// sync-nube.js (Versión Segura: Firebase Auth + Google Sign-In + Public/Private)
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
  if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(firebaseConfig);

  const auth = firebase.auth();
  const rtdb = firebase.database();
  const rootRef = rtdb.ref('tienda_v3');

  const DB_KEY = 'tienda_fisica_shared_db_v3';
  const STAFF_KEY = 'tienda_fisica_staff_v3';
  const TALENT_KEY = 'tienda_fisica_talent_v3';

  const isStaffApp = /panel-staff|domiciliario/i.test(location.pathname);
  let activeUid = null;
  let activeStaffProfile = null;
  let privateListenersAttached = false;
  let customerListener = null;
  const attachedRefs = [];

  const encodeKey = (k) => encodeURIComponent(String(k)).replace(/\./g, '%2E');
  const decodeKey = (k) => { try { return decodeURIComponent(String(k)); } catch (e) { return String(k); } };
  const cleanForFirebase = (obj) => JSON.parse(JSON.stringify(obj));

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
        writeLocalDb({ products: list });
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

  function attachPrivateStaffListeners(role) {
    if (privateListenersAttached) return;
    privateListenersAttached = true;

    listen(rootRef.child('orders'), (snap) => {
      const val = snap.val();
      writeLocalDb({ orders: val ? Object.values(val) : [] });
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
      if (val) {
        localStorage.setItem(TALENT_KEY, JSON.stringify(val));
        notifyLocalStorageUpdate(TALENT_KEY);
      }
    });

    if (role === 'ADMIN' || role === 'AUX') {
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
          localStorage.setItem(STAFF_KEY, JSON.stringify(list));
          notifyLocalStorageUpdate(STAFF_KEY);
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

    // En la vitrina (index.html), tanto visitantes anónimos como Google Sign-In son clientes
    if (!isStaffApp) {
      attachCustomerUserListener(user.uid);
      window.dispatchEvent(new CustomEvent('cloudsync:customerAuth', {
        detail: { uid: user.uid, isAnonymous: user.isAnonymous, displayName: user.displayName || '', email: user.email || '' }
      }));
      return;
    }

    // En panel-staff o domiciliario se exige usuario real de Correo/Contraseña (no anónimo)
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

  function sanitizeOrderForPublicTrack(o, ownerUid) {
    return cleanForFirebase({
      orderId: o.orderId,
      paymentRef: o.paymentRef,
      ownerUid: ownerUid || o.ownerUid || '',
      createdAt: o.createdAt,
      customerFirstName: String(o.customerName || 'Cliente').split(' ')[0],
      deliveryType: o.deliveryType,
      shippingCity: o.shippingCity || '',
      paymentMethod: o.paymentMethod || '',
      paymentStatus: o.paymentStatus || 'Por Verificar',
      paymentVerifiedAt: o.paymentVerifiedAt || '',
      paymentProof: o.paymentProof || null,
      carrier: o.carrier || '',
      trackingGuide: o.trackingGuide || '',
      status: o.status || 'Pendiente',
      totalCop: o.totalCop || 0,
      items: (o.items || []).map(i => ({ name: i.name, variant: i.variant || '', qty: i.qty, unitPrice: i.unitPrice }))
    });
  }

  window.CloudSync = {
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
        return { ok: true, staff: activeStaffProfile };
      } catch (err) {
        return { ok: false, error: 'Usuario/correo o contraseña incorrectos.' };
      }
    },

    signOutStaff: async function () {
      detachAllListeners();
      activeStaffProfile = null;
      try {
        localStorage.removeItem(DB_KEY);
        localStorage.removeItem(STAFF_KEY);
        localStorage.removeItem(TALENT_KEY);
      } catch (e) {}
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
        await rootRef.child('staffDirectory/' + newUid).set({
          user: user.trim().toLowerCase(),
          email: cleanEmail,
          name: name.trim(),
          role: role || 'AUX',
          active: true
        });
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
      await rootRef.child(`staffDirectory/${uid}/active`).set(!!active);
    },

    fetchOrderTrack: async function (paymentRef) {
      const cleanRef = String(paymentRef || '').trim().toUpperCase();
      if (!/^REF-PAY-\d{4,10}$/.test(cleanRef)) return null;
      try {
        const snap = await rootRef.child('orderTrack/' + encodeKey(cleanRef)).once('value');
        return snap.val() || null;
      } catch (e) { return null; }
    },

    pushOrderFromCustomer: async function (fullOrder, updatedProducts) {
      let uid = activeUid || (auth.currentUser && auth.currentUser.uid) || '';
      if (!uid) {
        const c = await auth.signInAnonymously();
        uid = c.user.uid;
        activeUid = uid;
      }
      fullOrder.ownerUid = uid;
      const updates = {};
      updates['orders/' + encodeKey(fullOrder.orderId)] = cleanForFirebase(fullOrder);
      updates['orderTrack/' + encodeKey(fullOrder.paymentRef)] = sanitizeOrderForPublicTrack(fullOrder, uid);
      (updatedProducts || []).forEach(p => {
        updates['public/products/' + encodeKey(p.id) + '/stock'] = p.stock;
        if (p.variantStock && typeof p.variantStock === 'object') {
          Object.entries(p.variantStock).forEach(([vk, qty]) => {
            updates['public/products/' + encodeKey(p.id) + '/variantStock/' + encodeKey(vk)] = qty;
          });
        }
      });
      await rootRef.update(updates);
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
      updates['public/products/' + encodeKey(prod.id)] = prod.stock;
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
        updates['public/products/' + encodeKey(p.id)] = encodeProductForCloud(p);
      });
      await rootRef.update(updates);
    },

    pushClubUser: async function (uidOrKey, userObj) {
      const targetUid = uidOrKey || activeUid;
      if (!targetUid || !userObj) return;
      await rootRef.child('clubUsers/' + encodeKey(targetUid)).set(cleanForFirebase(userObj));
    },

    pushTicket: async function (ticket) {
      if (!ticket || !ticket.ticketId) return;
      await rootRef.child('private/tickets/' + encodeKey(ticket.ticketId)).set(cleanForFirebase(ticket));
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
