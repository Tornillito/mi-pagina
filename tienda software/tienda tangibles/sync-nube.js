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

  firebase.initializeApp(firebaseConfig);
  const rtdb = firebase.database();
  const rootRef = rtdb.ref('tienda_v3');

  const DB_KEY = 'tienda_fisica_shared_db_v3';
  const STAFF_KEY = 'tienda_fisica_staff_v3';
  const TALENT_KEY = 'tienda_fisica_talent_v3';

  let remoteReady = false;
  let applyingRemote = false;

  const encodeKey = (k) => encodeURIComponent(String(k)).replace(/\./g, '%2E');
  const decodeKey = (k) => decodeURIComponent(String(k));

  function mapToObjById(arr, idField) {
    const out = {};
    (arr || []).forEach((item) => {
      if (item && item[idField]) out[encodeKey(item[idField])] = item;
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
      out[encodeKey(email)] = val;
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
      const mergedDb = {
        storeProfile: r.storeProfile || localDb.storeProfile || {},
        pricingCfg: r.pricingCfg || localDb.pricingCfg || {},
        products: r.products ? objToArray(r.products) : (localDb.products || []),
        orders: r.orders ? objToArray(r.orders) : (localDb.orders || []),
        tickets: r.tickets ? objToArray(r.tickets) : (localDb.tickets || []),
        demandTrends: r.demandTrends ? objToArray(r.demandTrends) : (localDb.demandTrends || []),
        users: r.users ? decodeUsers(r.users) : (localDb.users || {})
      };

      const nextDbJson = JSON.stringify(mergedDb);
      if (localStorage.getItem(DB_KEY) !== nextDbJson) {
        localStorage.setItem(DB_KEY, nextDbJson);
        window.dispatchEvent(new StorageEvent('storage', { key: DB_KEY }));
      }

      if (remote.staffAccounts) {
        const nextStaffJson = JSON.stringify(objToArray(remote.staffAccounts));
        if (localStorage.getItem(STAFF_KEY) !== nextStaffJson) {
          localStorage.setItem(STAFF_KEY, nextStaffJson);
          window.dispatchEvent(new StorageEvent('storage', { key: STAFF_KEY }));
        }
      }

      if (remote.talentOrg) {
        localStorage.setItem(TALENT_KEY, JSON.stringify(remote.talentOrg));
      }
    } finally {
      applyingRemote = false;
    }
  });

  window.CloudSync = {
    pushAllFromLocal: function (dbObj) {
      if (applyingRemote || !remoteReady || !dbObj) return;
      rootRef.child('sharedDb').set({
        storeProfile: dbObj.storeProfile || {},
        pricingCfg: dbObj.pricingCfg || {},
        products: mapToObjById(dbObj.products, 'id'),
        orders: mapToObjById(dbObj.orders, 'orderId'),
        tickets: mapToObjById(dbObj.tickets, 'ticketId'),
        demandTrends: mapToObjById(dbObj.demandTrends, 'id'),
        users: encodeUsers(dbObj.users)
      }).catch(console.error);
    },
    pushSingleOrder: function (order) {
      if (!order || !order.orderId) return;
      rootRef.child('sharedDb/orders/' + encodeKey(order.orderId)).set(order).catch(console.error);
    },
    pushProductStock: function (prod) {
      if (!prod || !prod.id) return;
      rootRef.child('sharedDb/products/' + encodeKey(prod.id)).set(prod).catch(console.error);
    },
    pushStaff: function (staffList) {
      if (applyingRemote || !remoteReady || !staffList) return;
      rootRef.child('staffAccounts').set(mapToObjById(staffList, 'user')).catch(console.error);
    },
    pushTalent: function (talentObj) {
      if (applyingRemote || !remoteReady || !talentObj) return;
      rootRef.child('talentOrg').set(talentObj).catch(console.error);
    }
  };
})();
