// Isolate tests from the real OS keychain.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'keytar') {
    return { url: new URL('./mock-keytar.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
