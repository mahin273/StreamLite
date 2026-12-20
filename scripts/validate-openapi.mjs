#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OPENAPI_DIR = resolve(ROOT_DIR, 'docs/openapi');
const SERVICES_DIR = resolve(ROOT_DIR, 'services');
const PROBE_PATHS = new Set(['/healthz', '/readyz']);

function joinHttpPath(prefix, sub) {
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
  const cleanSub = sub.replace(/^\/+|\/+$/g, '');
  const combined = [cleanPrefix, cleanSub].filter(Boolean).join('/');
  const normalized = `/${combined}`.replace(/:([a-zA-Z0-9_]+)/g, '{$1}');
  return normalized === '' ? '/' : normalized;
}

async function extractControllerRoutes(serviceName) {
  const httpDir = resolve(SERVICES_DIR, serviceName, 'src/http');
  let entries;
  try {
    entries = await readdir(httpDir);
  } catch {
    return [];
  }

  const routes = [];
  for (const entry of entries) {
    if (!entry.endsWith('.controller.ts')) continue;
    const src = await readFile(join(httpDir, entry), 'utf8');
    const ctrlMatch = src.match(/@Controller\(([^)]*)\)/);
    if (!ctrlMatch) continue;
    const prefixArg = ctrlMatch[1].trim().replace(/^['"`]|['"`]$/g, '');

    const methodRegex = /@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/g;
    let match;
    while ((match = methodRegex.exec(src)) !== null) {
      const verb = match[1].toLowerCase();
      const rawSub = match[2].trim().replace(/^['"`]|['"`]$/g, '');
      routes.push({
        file: `services/${serviceName}/src/http/${entry}`,
        method: verb,
        path: joinHttpPath(prefixArg, rawSub),
      });
    }
  }
  return routes;
}

function collectRefs(node, found = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, found);
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') {
        found.push(v);
      } else {
        collectRefs(v, found);
      }
    }
  }
  return found;
}

function resolveLocalRef(doc, ref) {
  if (!ref.startsWith('#/')) return false;
  const segments = ref.slice(2).split('/');
  let cur = doc;
  for (const seg of segments) {
    if (!cur || typeof cur !== 'object' || !(seg in cur)) {
      return false;
    }
    cur = cur[seg];
  }
  return cur !== undefined;
}

async function main() {
  const files = (await readdir(OPENAPI_DIR)).filter((f) => f.endsWith('.yaml')).sort();
  if (files.length === 0) {
    throw new Error('No OpenAPI YAML specs found in docs/openapi');
  }

  const errors = [];

  for (const file of files) {
    const serviceName = file.replace(/\.yaml$/, '');
    const raw = await readFile(join(OPENAPI_DIR, file), 'utf8');
    const doc = parseYaml(raw);

    if (!doc || typeof doc !== 'object') {
      errors.push(`${file}: invalid YAML document`);
      continue;
    }
    if (!String(doc.openapi ?? '').startsWith('3.')) {
      errors.push(`${file}: openapi field must be 3.x (got ${doc.openapi})`);
    }
    if (!doc.info?.title || !doc.info?.version) {
      errors.push(`${file}: info.title and info.version are required`);
    }
    if (!doc.paths || typeof doc.paths !== 'object') {
      errors.push(`${file}: missing paths object`);
      continue;
    }

    for (const ref of collectRefs(doc)) {
      if (!resolveLocalRef(doc, ref)) {
        errors.push(`${file}: unresolved $ref "${ref}"`);
      }
    }

    const documented = new Set();
    for (const [pathKey, ops] of Object.entries(doc.paths)) {
      if (!ops || typeof ops !== 'object') continue;
      for (const [verb, op] of Object.entries(ops)) {
        const method = verb.toLowerCase();
        if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
        if (!op.responses || Object.keys(op.responses).length === 0) {
          errors.push(`${file}: ${method.toUpperCase()} ${pathKey} missing responses`);
        }
        documented.add(`${method} ${pathKey}`);
      }
    }

    const liveRoutes = await extractControllerRoutes(serviceName);
    const liveSet = new Set(liveRoutes.map((r) => `${r.method} ${r.path}`));

    for (const r of liveRoutes) {
      const key = `${r.method} ${r.path}`;
      if (!documented.has(key)) {
        errors.push(`${file}: missing live route "${r.method.toUpperCase()} ${r.path}" from ${r.file}`);
      }
    }

    for (const docOp of documented) {
      const [, pathOnly] = docOp.split(' ', 2);
      if (PROBE_PATHS.has(pathOnly)) continue;
      if (!liveSet.has(docOp)) {
        errors.push(`${file}: documented route "${docOp}" does not exist in services/${serviceName}/src/http`);
      }
    }

    console.log(
      `[openapi-lint] OK ${file} (${documented.size} operations, ${liveRoutes.length} controller handlers)`,
    );
  }

  if (errors.length > 0) {
    console.error('\n[openapi-lint] Failed with errors:');
    for (const e of errors) console.error(` - ${e}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
