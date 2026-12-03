import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

// Run the app's TypeScript modules with Node's built-in test runner, using
// the same @/ alias as Next. No build output or test dependency is needed.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server' || specifier === 'next/headers') {
      return nextResolve(`${specifier}.js`, context);
    }
    let url;
    if (specifier.startsWith('@/')) {
      url = new URL(`../src/${specifier.slice(2)}`, import.meta.url);
    } else if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      url = new URL(specifier, context.parentURL);
    }
    if (url && !existsSync(fileURLToPath(url))) {
      const typescript = new URL(`${url.href}.ts`);
      if (existsSync(fileURLToPath(typescript))) return nextResolve(typescript.href, context);
    }
    return nextResolve(specifier.startsWith('@/') ? url.href : specifier, context);
  },
});
