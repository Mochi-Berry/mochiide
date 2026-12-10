import assert from "../assert.js";
const strict = assert.strict;
export const { AssertionError, ok, fail, equal, notEqual, strictEqual, notStrictEqual, deepEqual, notDeepEqual, deepStrictEqual,
    notDeepStrictEqual, throws, doesNotThrow, rejects, doesNotReject, ifError, match, doesNotMatch } = strict;
export { strict };
export default strict;
