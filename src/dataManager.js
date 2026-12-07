import { agencies } from "./config";
import localForage from "localforage";

localForage.config({
  name: "TransitstatOffline",
  storeName: "TransitstatOfflineStore",
  version: "3"
})

const FEED_KEY_PREFIX = 'transitstatus_datamanager_v2_feed_'; // one IndexedDB entry per agency
const ACCESSED_KEY = 'transitstatus_datamanager_v2_accessed';
const LEGACY_DATA_KEY = 'transitstatus_datamanager_v1_data';
const LEGACY_ENDPOINTS_KEY = 'transitstatus_datamanager_v1_endpoints';

const STALE_MS = 30 * 1000; // cached data younger than this is returned without fetching
const RETRY_MS = 15 * 1000; // after a failed fetch, serve cache without retrying for this long
const TIMEOUT_MS = 5 * 1000;
const DEFAULT_UPDATE_FREQUENCY = 30 * 1000; // background loop interval when the agency doesn't set one
const ACTIVE_WINDOW_MS = 15 * 60 * 1000; // keep looping agencies accessed within this window

// navigator.onLine === false is reliable (no network at all); true only means "maybe".
const isDefinitelyOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

export class DataManager {
  constructor() {
    this._feeds = new Map(); // agency -> { data, fetchedAt }
    this._inflight = new Map(); // agency -> Promise<{ data, fetchedAt }>
    this._loops = new Map(); // agency -> interval id
    this._lastFailed = {}; // agency -> timestamp of last failed fetch

    try {
      this._accessed = JSON.parse(localStorage.getItem(ACCESSED_KEY) ?? '{}');
    } catch {
      this._accessed = {};
    }

    // refresh everything we're looping as soon as the network comes back
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this._loops.forEach((_, agency) => this._backgroundRefresh(agency));
      });
    }
  };

  // Startup: drop the old cache format and start background loops for recently used agencies.
  async checkDataStatusAndUpdate() {
    try {
      localForage.removeItem(LEGACY_DATA_KEY).catch(() => { });
      localStorage.removeItem(LEGACY_ENDPOINTS_KEY);

      Object.keys(this._accessed).forEach((agency) => {
        if (agencies[agency] && this._isActive(agency)) this._startLoop(agency);
      });
    } catch (e) {
      console.log('DataManager: Startup error', e);
    }
  };

  async getData(agency, path) {
    if (!agencies[agency]) return 'Not found';
    this._markAccessed(agency);
    this._startLoop(agency);

    const cached = await this._load(agency);
    let entry = cached;

    const isStale = !cached || Date.now() - cached.fetchedAt >= STALE_MS;
    const recentlyFailed = Date.now() - (this._lastFailed[agency] ?? 0) < RETRY_MS;

    if (isStale && isDefinitelyOffline()) {
      if (!cached) return 'Not found';
      console.log(`DataManager: Offline, serving cached ${agency}`);
    } else if (isStale && !(cached && recentlyFailed)) {
      try {
        entry = await this._refresh(agency);
      } catch (e) {
        console.log(`DataManager: Could not fetch ${agency}${cached ? ', falling back to cached data' : ''}:`, e);
        if (!cached) return 'Not found';
      }
    }

    let finalData = entry.data;
    const endpointArr = path.split('/').filter(n => n);

    for (let i = 0; i < endpointArr.length; i++) {
      if (finalData[endpointArr[i]]) {
        finalData = finalData[endpointArr[i]];
      } else {
        console.log(`DataManager: Not Found ${agency} data ${path}`)
        return 'Not found'
      }
    }

    console.log(`DataManager: Returning ${agency} data '${path}' (Valid as of ${new Date(entry.fetchedAt).toLocaleString()})`)
    return finalData;
  };

  // Wipes everything the data manager has stored.
  async clearCache() {
    this._loops.forEach((id) => clearInterval(id));
    this._loops.clear();
    this._feeds.clear();
    this._accessed = {};
    localStorage.removeItem(ACCESSED_KEY);
    localStorage.removeItem(LEGACY_ENDPOINTS_KEY);

    const keys = await localForage.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith(FEED_KEY_PREFIX) || key === LEGACY_DATA_KEY || key === LEGACY_ENDPOINTS_KEY)
        .map((key) => localForage.removeItem(key))
    );
  };

  // Hydrates an agency from IndexedDB into memory the first time it is needed.
  async _load(agency) {
    if (!this._feeds.has(agency)) {
      try {
        const saved = await localForage.getItem(FEED_KEY_PREFIX + agency);
        // a fetch may have finished while we were reading; don't clobber newer data
        if (saved && saved.data && !this._feeds.has(agency)) this._feeds.set(agency, saved);
      } catch (e) {
        console.log(`DataManager: Could not read cached ${agency}`, e);
      }
    }
    return this._feeds.get(agency);
  };

  // Fetches an agency feed. Concurrent callers share one request. Never touches cached data on failure.
  _refresh(agency) {
    if (this._inflight.has(agency)) return this._inflight.get(agency);

    const request = (async () => {
      try {
        const res = await fetch(`${agencies[agency].endpoint}?t=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const entry = { data: await res.json(), fetchedAt: Date.now() };
        this._feeds.set(agency, entry);
        delete this._lastFailed[agency];
        localForage.setItem(FEED_KEY_PREFIX + agency, entry)
          .catch((e) => console.log(`DataManager: Could not save ${agency}`, e));

        console.log(`DataManager: ${agency} ${new Date().toISOString()}`);
        return entry;
      } catch (e) {
        this._lastFailed[agency] = Date.now();
        throw e;
      }
    })().finally(() => this._inflight.delete(agency));

    this._inflight.set(agency, request);
    return request;
  };

  // Keeps an agency's data fresh in the background while it's in use. Stops itself once the
  // agency hasn't been accessed for ACTIVE_WINDOW_MS; the next getData starts it again.
  _startLoop(agency) {
    if (this._loops.has(agency)) return;

    this._backgroundRefresh(agency);
    const id = setInterval(() => {
      if (!this._isActive(agency)) {
        clearInterval(id);
        this._loops.delete(agency);
        console.log(`DataManager: Stopped background updates for ${agency}`);
        return;
      }
      this._backgroundRefresh(agency);
    }, agencies[agency].updateFrequency ?? DEFAULT_UPDATE_FREQUENCY);

    this._loops.set(agency, id);
  };

  _backgroundRefresh(agency) {
    if (isDefinitelyOffline()) return;
    this._load(agency)
      .then(() => this._refresh(agency))
      .catch((e) => console.log(`DataManager: Background update of ${agency} failed`, e));
  };

  _isActive(agency) {
    return Date.now() - (this._accessed[agency] ?? 0) < ACTIVE_WINDOW_MS;
  };

  _markAccessed(agency) {
    const now = Date.now();
    if (now - (this._accessed[agency] ?? 0) < 60 * 1000) return; // avoid writing on every poll
    this._accessed[agency] = now;
    try {
      localStorage.setItem(ACCESSED_KEY, JSON.stringify(this._accessed));
    } catch { }
  };
}
