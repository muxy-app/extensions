export function lastResult(fn) {
  let last = null;
  return (...args) => {
    if (!last || last.args.length !== args.length || last.args.some((arg, index) => arg !== args[index])) last = { args, value: fn(...args) };
    return last.value;
  };
}
