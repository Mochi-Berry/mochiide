// node:util/types for MochiBerry.
const tag = (v) => Object.prototype.toString.call(v);
const TA = Object.getPrototypeOf(Uint8Array);
const AsyncFunction = (async () => {}).constructor;
const GeneratorFunction = function* () {}.constructor;
const AsyncGeneratorFunction = async function* () {}.constructor;

export const isPromise = (v) => v instanceof Promise;
export const isRegExp = (v) => v instanceof RegExp;
export const isDate = (v) => v instanceof Date;
export const isNativeError = (v) => v instanceof Error || tag(v) === "[object Error]";
export const isMap = (v) => v instanceof Map;
export const isSet = (v) => v instanceof Set;
export const isWeakMap = (v) => v instanceof WeakMap;
export const isWeakSet = (v) => v instanceof WeakSet;
export const isArrayBuffer = (v) => v instanceof ArrayBuffer;
export const isSharedArrayBuffer = (v) => typeof SharedArrayBuffer !== "undefined" && v instanceof SharedArrayBuffer;
export const isAnyArrayBuffer = (v) => isArrayBuffer(v) || isSharedArrayBuffer(v);
export const isArrayBufferView = (v) => ArrayBuffer.isView(v);
export const isDataView = (v) => v instanceof DataView;
export const isTypedArray = (v) => v instanceof TA;
export const isUint8Array = (v) => v instanceof Uint8Array;
export const isUint8ClampedArray = (v) => v instanceof Uint8ClampedArray;
export const isUint16Array = (v) => v instanceof Uint16Array;
export const isUint32Array = (v) => v instanceof Uint32Array;
export const isInt8Array = (v) => v instanceof Int8Array;
export const isInt16Array = (v) => v instanceof Int16Array;
export const isInt32Array = (v) => v instanceof Int32Array;
export const isFloat32Array = (v) => v instanceof Float32Array;
export const isFloat64Array = (v) => v instanceof Float64Array;
export const isBigInt64Array = (v) => v instanceof BigInt64Array;
export const isBigUint64Array = (v) => v instanceof BigUint64Array;
export const isAsyncFunction = (v) => v instanceof AsyncFunction || v instanceof AsyncGeneratorFunction;
export const isGeneratorFunction = (v) => v instanceof GeneratorFunction || v instanceof AsyncGeneratorFunction;
export const isGeneratorObject = (v) => tag(v) === "[object Generator]";
export const isMapIterator = (v) => tag(v) === "[object Map Iterator]";
export const isSetIterator = (v) => tag(v) === "[object Set Iterator]";
export const isBoxedPrimitive = (v) => v instanceof Number || v instanceof String || v instanceof Boolean || v instanceof Symbol || (typeof BigInt !== "undefined" && v instanceof BigInt);
export const isNumberObject = (v) => v instanceof Number;
export const isStringObject = (v) => v instanceof String;
export const isBooleanObject = (v) => v instanceof Boolean;
export const isSymbolObject = (v) => typeof v === "object" && v !== null && tag(v) === "[object Symbol]";
export const isBigIntObject = (v) => typeof v === "object" && v !== null && tag(v) === "[object BigInt]";
export const isArgumentsObject = (v) => tag(v) === "[object Arguments]";
export const isModuleNamespaceObject = (v) => tag(v) === "[object Module]";
export const isProxy = () => false;
export const isExternal = (v) => typeof v === "object" && v !== null && tag(v) === "[object NapiExternal]";
export const isWeakRef = (v) => typeof WeakRef !== "undefined" && v instanceof WeakRef;
export const isKeyObject = (v) => !!(v && v.constructor && v.constructor.name === "KeyObject");
export const isCryptoKey = (v) => !!(v && v.constructor && v.constructor.name === "CryptoKey");

const types = {
    isPromise, isRegExp, isDate, isNativeError, isMap, isSet, isWeakMap, isWeakSet, isArrayBuffer, isSharedArrayBuffer,
    isAnyArrayBuffer, isArrayBufferView, isDataView, isTypedArray, isUint8Array, isUint8ClampedArray, isUint16Array,
    isUint32Array, isInt8Array, isInt16Array, isInt32Array, isFloat32Array, isFloat64Array, isBigInt64Array,
    isBigUint64Array, isAsyncFunction, isGeneratorFunction, isGeneratorObject, isMapIterator, isSetIterator,
    isBoxedPrimitive, isNumberObject, isStringObject, isBooleanObject, isSymbolObject, isBigIntObject,
    isArgumentsObject, isModuleNamespaceObject, isProxy, isExternal, isWeakRef, isKeyObject, isCryptoKey,
};
export default types;
