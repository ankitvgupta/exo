let imports;

export function initialize(data) {
  imports = data;
}

export function resolve(specifier, context, nextResolve) {
  const url = imports.get(context.parentURL)?.get(specifier);
  return url ? { shortCircuit: true, url } : nextResolve(specifier, context);
}
