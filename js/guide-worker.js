import { extract } from './guide.js';
onmessage = e => { const { o, k, rate, around } = e.data; postMessage(extract(o, k, rate, around)); };
