import { getGoogleMcpProvider } from './google-mcp-providers.mjs';
const LOCAL=Object.freeze({'heavenzfire-local-search':Object.freeze({id:'heavenzfire-local-search',name:'HeavenzFire Local Sovereign Search',transport:'stdio',mode:'stdio',networkAccess:'none',storage:'owner-selected local filesystem directory'})});
export function getMcpProvider(id){const google=getGoogleMcpProvider(id);if(google)return google;const local=LOCAL[id];return local?{...local}:null;}
export function listMcpProviders(){return Object.values(LOCAL).map(p=>({...p}));}
function absolute(v){return typeof v==='string'&&(v.startsWith('/')||/^[A-Za-z]:[\\/]/.test(v));}
export function buildLocalSovereignSearchConfig({nodeExecutable,serverScript,dataDirectory}={}){for(const[name,value]of Object.entries({nodeExecutable,serverScript,dataDirectory}))if(!absolute(value))throw TypeError(name+' must be an absolute path');return Object.freeze({providerId:'heavenzfire-local-search',command:nodeExecutable,args:Object.freeze([serverScript,'--data-dir',dataDirectory]),transport:'stdio'});}
