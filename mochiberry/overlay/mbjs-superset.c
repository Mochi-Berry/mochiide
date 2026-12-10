/* mbjs-superset.c - ECMAScript superset registry (see mbjs-superset.h).
 * Rebuilt for the Linux build from mbjs-superset.h and the strings of the last Windows object. */
#include <string.h>
#include "mbjs-superset.h"

static const MBJSSupersetDesc g_supersets[] = {
    { "typescript", "Typed superset of JS: optional type annotations, classes, interfaces, modules", "strict" },
    { "objective-j", "JS superset adding traditional inheritance and Smalltalk/Objective-C dynamic dispatch", "strict" },
    { "js++", "JS superset with a sound type system (optional type declarations)", "strict" },
    { "atscript", "(defunct) superset of TypeScript, hence of JavaScript; annotations + type introspection", "strict" },
    { "six", "JS superset enabling ECMAScript 6 syntax via a transpiler", "strict" },
    { "latte", "JS extension bringing CoffeeScript features in familiar JS syntax (monads, comprehensions)", "strict" },
    { "jsx", "XML-like syntax extension for element trees (React); valid JS is valid JSX", "strict" },
    { "oj", "Objective-C-inspired JS superset with a small runtime and built-in obfuscator", "strict" },
    { "yapl", "Superset of the ECMA-262 JS spec, adding Ruby/Python-inspired features", "strict" },
    { "civet", "Superset of TypeScript, hence of JavaScript, with terser syntax", "strict" },
    { "yappacino", "Esolang: JavaScript superset transpiled to JavaScript", "strict" },
    { NULL, NULL, NULL }
};

const MBJSSupersetDesc *mbjs_superset_list(void) { return g_supersets; }

static int is_default(const char *name)
{
    return !name || !*name || !strcmp(name, MBJS_SUPERSET_DEFAULT);
}

const MBJSSupersetDesc *mbjs_superset_lookup(const char *name)
{
    const MBJSSupersetDesc *d;
    if (is_default(name))
        return NULL;
    for (d = g_supersets; d->name; d++)
        if (!strcmp(d->name, name))
            return d;
    return NULL;
}

int mbjs_superset_is(const char *name, const char *which)
{
    if (is_default(name))
        return is_default(which);
    return which && !strcmp(name, which);
}
