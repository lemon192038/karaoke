import { extract } from './guide.js';
onmessage = e => { const { o, k, os, ks, rate, around } = e.data; postMessage(extract(o, k, rate, around, os, ks)); };
