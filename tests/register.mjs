// Lets the tests import plugin sources whose own imports leave out ".ts"
// (as the esbuild bundle allows), e.g. `import { generateHash } from "./hash"`.
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, next) {
    try {
        return await next(specifier, context);
    } catch (error) {
        if (error && error.code === "ERR_MODULE_NOT_FOUND" && specifier.startsWith(".") && !/\\.[cm]?[jt]s$/.test(specifier)) {
            return next(specifier + ".ts", context);
        }
        throw error;
    }
}
`));
