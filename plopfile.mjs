import { register } from "tsx/esm/api";

register();
const { default: registerPlop } = await import("./tooling/plop/plopfile.ts");

export default function (plop) {
  return registerPlop(plop);
}
