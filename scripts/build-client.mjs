#!/usr/bin/env node
/**
 * Build root client.js from modular ESM sources in ui/ using esbuild.
 *
 * DSH loads client plugins via window.__ModuleLoader__.load({ id, factory: require => ... })
 * with CommonJS-like `require('react')` and `module.exports`, so we bundle ui/index.js
 * with format: 'cjs', external: ['react'], minify: false and wrap it with the exact
 * DSH loader envelope.
 */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = path.join(ROOT, 'ui', 'index.js')
const OUTFILE = path.join(ROOT, 'client.js')

const BANNER = `window.__ModuleLoader__.load({
  id: 'dsh-get-it-for-free',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
`

const FOOTER = `
    return module.exports
  },
})
`

await build({
  entryPoints: [ENTRY],
  outfile: OUTFILE,
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: ['es2022'],
  external: ['react'],
  minify: false,
  keepNames: true,
  treeShaking: true,
  charset: 'utf8',
  logLevel: 'info',
  banner: { js: BANNER },
  footer: { js: FOOTER },
})
