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

  if (!firebase.apps || !firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
  }
  const rtdb = firebase.database();
  const rootRef = rtdb.ref('tienda_v3');

  const DB_KEY = 'tienda_fisica_shared_db_v3';
  const STAFF_KEY = 'tienda_fisica_staff_v3';
  const TALENT_KEY = 'tienda_fisica_talent_v3';

  let remoteReady = false;
  let applyingRemote = false;

  const encodeKey = (k) => encodeURIComponent(String(k)).replace(/\./g, '%2E');
  const decodeKey = (k) => {
    try { return decodeURIComponent(String(k)); }
    catch (e) { return String(k); }
  };

  // Elimina valores undefined (Firebase RTDB los rechaza)
  function cleanForFirebase(obj) {
    return JSON.parse(JSON.stringify(obj));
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
    if (copy.variantStock && typeof copy.variantStock === 'object') {
      const encVs = {};
      Object.entries(copy.variantStock).forEach(([k, v]) => {
        encVs[encodeKey(k)] = v;
      });
      copy.variantStock = encVs;
    }
    return copy;
  }

  function decodeProductFromCloud(prod) {
    if (!prod || typeof prod !== 'object') return prod;
    const copy = cleanForFirebase(prod);
    if (copy.variantStock && typeof copy.variantStock === 'object') {
      const decVs = {};
      Object.entries(copy.variantStock).forEach(([k, v]) => {
        decVs[decodeKey(k)] = v;
      });
      copy.variantStock = decVs;
    }
    return copy;
  }

  function mapProductsToObj(arr) {
    const out = {};
    (arr || []).forEach((item) => {
      if (item && item.id) out[encodeKey(item.id)] = encodeProductForCloud(item);
    });
    return out;
  }

  function mapToObjById(arr, idField) {
    const out = {};
    (arr || []).forEach((item) => {
      if (item && item[idField]) out[encodeKey(item[idField])] = cleanForFirebase(item);
    });
    return out;
  }

  function objToArray(obj) {
    if (!obj || typeof obj !== 'object') return [];
    return Object.values(obj);
  }

  function encodeUsers(usersObj) {
    const out = {};
    Object.entries(usersObj || {}).forEach(([email, val]) => {
      if (val && typeof val === 'object') out[encodeKey(email)] = cleanForFirebase(val);
    });
    return out;
  }

  function decodeUsers(usersObj) {
    const out = {};
    Object.entries(usersObj || {}).forEach(([k, val]) => {
      out[decodeKey(k)] = val;
    });
    return out;
  }

  function notifyLocalStorageUpdate(key) {
    try {
      window.dispatchEvent(new StorageEvent('storage', { key: key, url: window.location.href }));
    } catch (e) {
      try {
        window.dispatchEvent(new StorageEvent('storage', { key: key }));
      } catch (e2) {}
    }
  }

  rootRef.on('value', (snap) => {
    const remote = snap.val();
    remoteReady = true;

    // Si Firebase está vacío la primera vez, sube los datos iniciales desde panel-staff-v2.html
    if (!remote || !remote.sharedDb) {
      if (location.pathname.includes('panel-staff')) {
        setTimeout(() => {
          const localRaw = localStorage.getItem(DB_KEY);
          if (localRaw) window.CloudSync.pushAllFromLocal(JSON.parse(localRaw));
          const staffRaw = localStorage.getItem(STAFF_KEY);
          if (staffRaw) window.CloudSync.pushStaff(JSON.parse(staffRaw));
          const talentRaw = localStorage.getItem(TALENT_KEY);
          if (talentRaw) window.CloudSync.pushTalent(JSON.parse(talentRaw));
        }, 1200);
      }
      return;
    }

    applyingRemote = true;
    try {
      const r = remote.sharedDb;
      const localDb = JSON.parse(localStorage.getItem(DB_KEY) || '{}');
      const mergedStore = Object.assign({}, localDb.storeProfile || {}, r.storeProfile || {});
      const mergedPricing = Object.assign({}, localDb.pricingCfg || {}, r.pricingCfg || {});
      mergedStore.paymentAccountsText = cleanPaymentAccountsText(mergedStore.paymentAccountsText, mergedPricing.whatsappNumber);

      const mergedDb = {
        storeProfile: mergedStore,
        pricingCfg: mergedPricing,
        products: r.products ? objToArray(r.products).map(decodeProductFromCloud) : (localDb.products || []),
        orders: r.orders ? objToArray(r.orders) : [],
        tickets: r.tickets ? objToArray(r.tickets) : [],
        demandTrends: r.demandTrends ? objToArray(r.demandTrends) : [],
        users: r.users ? decodeUsers(r.users) : {}
      };

      const nextDbJson = JSON.stringify(mergedDb);
      if (localStorage.getItem(DB_KEY) !== nextDbJson) {
        localStorage.setItem(DB_KEY, nextDbJson);
        notifyLocalStorageUpdate(DB_KEY);
      }

      if (remote.staffAccounts) {
        const nextStaffJson = JSON.stringify(objToArray(remote.staffAccounts));
        if (localStorage.getItem(STAFF_KEY) !== nextStaffJson) {
          localStorage.setItem(STAFF_KEY, nextStaffJson);
          notifyLocalStorageUpdate(STAFF_KEY);
        }
      }

      if (remote.talentOrg) {
        const nextTalentJson = JSON.stringify(remote.talentOrg);
        if (localStorage.getItem(TALENT_KEY) !== nextTalentJson) {
          localStorage.setItem(TALENT_KEY, nextTalentJson);
          notifyLocalStorageUpdate(TALENT_KEY);
        }
      }
    } finally {
      applyingRemote = false;
    }
  });

  window.CloudSync = {
    pushAllFromLocal: function (dbObj) {
      if (applyingRemote || !remoteReady || !dbObj) return;
      const sp = cleanForFirebase(dbObj.storeProfile || {});
      const pc = cleanForFirebase(dbObj.pricingCfg || {});
      sp.paymentAccountsText = cleanPaymentAccountsText(sp.paymentAccountsText, pc.whatsappNumber);
      rootRef.child('sharedDb').set({
        storeProfile: sp,
        pricingCfg: pc,
        products: mapProductsToObj(dbObj.products),
        orders: mapToObjById(dbObj.orders, 'orderId'),
        tickets: mapToObjById(dbObj.tickets, 'ticketId'),
        demandTrends: mapToObjById(dbObj.demandTrends, 'id'),
        users: encodeUsers(dbObj.users)
      }).catch(console.error);
    },
    pushSingleOrder: function (order) {
      if (!order || !order.orderId) return;
      rootRef.child('sharedDb/orders/' + encodeKey(order.orderId)).set(cleanForFirebase(order)).catch(console.error);
    },
    pushProductStock: function (prod) {
      if (!prod || !prod.id) return;
      rootRef.child('sharedDb/products/' + encodeKey(prod.id)).set(encodeProductForCloud(prod)).catch(console.error);
    },
    pushSingleUser: function (userKey, userObj) {
      if (!userKey || !userObj) return;
      rootRef.child('sharedDb/users/' + encodeKey(userKey)).set(cleanForFirebase(userObj)).catch(console.error);
    },
    pushStaff: function (staffList) {
      if (applyingRemote || !remoteReady || !staffList) return;
      rootRef.child('staffAccounts').set(mapToObjById(staffList, 'user')).catch(console.error);
    },
    pushTalent: function (talentObj) {
      if (applyingRemote || !remoteReady || !talentObj) return;
      rootRef.child('talentOrg').set(cleanForFirebase(talentObj)).catch(console.error);
    }
  };
})();
