// The one place the tools read the owner's private settings: config.json in the tool's root folder. That file never
// enters this repository (config.example.json lists the keys with neutral values). Nothing here has a built-in value of
// the owner's: a key a tool needs and the file does not hold stops that tool with one plain line naming the key.
// No password, token or key is ever read into a setting. The tools do not handle those at all.
//
// The root folder is the one above tools/. NS_ROOT moves it (for tests only), and with it the config.json that is read.
// The file is read again on every call, so a test can change NS_ROOT between two calls.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const defaultRoot = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const toolRoot = () => process.env.NS_ROOT || defaultRoot();

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
const home = p => (p === '~' ? os.homedir() : p.startsWith('~/') ? os.homedir() + p.slice(1) : p);

// what each key holds: 'text', 'url' (text that starts with http:// or https://), 'path' (a leading ~/ means the home folder)
// or 'list' (a list of texts)
const KINDS = { text, url: v => { const t = text(v); return t && /^https?:\/\/[^\s]+$/.test(t) ? t : null; },
  path: v => { const t = text(v); return t ? home(t) : null; },
  list: v => (Array.isArray(v) && v.length && v.every(x => text(x)) ? v.map(x => text(x)) : null) };

// every setting as a plain object: {} when config.json is missing, damaged or not an object
export function readSettings() {
  try { const c = JSON.parse(fs.readFileSync(toolRoot() + '/config.json', 'utf8')); return isObj(c) ? c : {}; } catch (e) { return {}; }
}
// the value of a key, or null when the file does not hold a usable one
export const want = (key, kind = 'text') => KINDS[kind](readSettings()[key]);
// the value of a key a tool needs: a missing or unusable one stops the tool with one line
export function need(key, kind = 'text') {
  const v = want(key, kind);
  if (v == null) { console.error('Settings: config.json has no usable "' + key + '" (see config.example.json). Nothing was done.'); process.exit(78); }
  return v;
}

// the keys the tools need, by name. Each stops the tool when it is missing.
export const repoPath = () => need('repoPath', 'path');           // the clone of the repository the owner works in
export const prLinkBase = () => need('prLinkBase', 'url');               // the start of a pull request's link; the number follows
export const projectKey = () => need('projectKey');               // the code host's key for the project that holds the repository
export const repository = () => need('repository');              // the repository's name on the code host
export const pageSlug = () => need('pageSlug');                   // the id of the hosted page's database
export const botAccounts = () => need('botAccounts', 'list');     // accounts on the code host that are robots, not people
export const recordsRoot = () => process.env.NS_RECORDS_ROOT || need('recordsRoot', 'path');   // where the app keeps its session records
// words the privacy filter never takes for a name (the owner's own product and company words): none when the key is absent
export const knownWords = () => want('knownWords', 'list') || [];
// where the sweep fetches pull request branches from (a git address; the owner's clone at repoPath is only read and fetched into)
export const fetchUrl = () => need('fetchUrl');
// other names the owner appears under on the code host (display name, the full account name): none when the key is absent
export const ownerNames = () => want('ownerNames', 'list') || [];
// path patterns (regular expressions) for files a tool writes in the repository: they do not count toward the size of a change.
// Lock files are always left out of the count; this key adds the repository's own generated files. None when the key is absent.
export const generatedPaths = () => want('generatedPaths', 'list') || [];
// the owner's account name on the code host
export const authorId = () => need('authorId');
