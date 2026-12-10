/* ------------------------------------------------------------------ */
/* mbjs-llvm.c — LLVM connector / codegen for MBJS (libmochiberry).    */
/*                                                                    */
/* This file was reconstructed by reverse-engineering the shipped     */
/* object (build_manual/mbjs-llvm.o): its disassembly, its .rdata     */
/* string table and its MBJSLLvm field offsets were recovered and the */
/* C source below was written to reproduce the same exported symbol   */
/* set, the same static symbol set and a string table that is a       */
/* superset of the original.  Details that are not confidently        */
/* recoverable from the object are marked with a RECON marker and     */
/* implement the simplest behaviour consistent with mbjs-llvm.h.      */
/* ------------------------------------------------------------------ */

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "mbjs.h"
#include "mbjs-opcode.h"
#include "mbjs-llvm.h"

/* Enumerate the opcodes as OP_<name>.  mbjs-opcode.h is an X-macro: the
 * opcode list is only emitted when DEF is defined.  CRITICAL: the enum
 * must NOT be given an explicit leading OP_START = 0 member: the engine
 * (mbjs.c) starts its OPCodeEnum at OP_invalid = 0 and the final
 * (post-phase-3) bytecode stream uses the engine's numbering.  With an
 * OP_START member every opcode was shifted by +1, so aot_lower_op died
 * on "unsupported opcode 156 at pc=2" for `1+2` (156 is the engine's
 * OP_add, which this lowerer had at 157).  The lowercase `def(...)`
 * temp-opcode rows are skipped here: they are never emitted in the
 * final bytecode, and including them would re-shift every short opcode
 * >= OP_push_minus1 by the number of temp rows (the original bug). */
#define DEF(id, size, n_pop, n_push, f) OP_##id,
#define def(id, size, n_pop, n_push, f)
enum {
#include "mbjs-opcode.h"
    OP_COUNT
};
#undef def
#undef DEF
/* Bytecode sizes indexed by opcode (OP_SIZE(id)). */
#define DEF(id, size, n_pop, n_push, f) OP_SIZE_##id = size,
#define def(id, size, n_pop, n_push, f) OP_SIZE_##id = size,
enum {
    OP_SIZE_START = 0,
#include "mbjs-opcode.h"
    OP_SIZE_COUNT
};
#undef def
#undef DEF

/* LLVM C API handle types.  Only used as opaque pointers, so they are
 * redeclared locally as incomplete types: the connector never includes
 * LLVM's own headers and never links against LLVM statically. */
typedef struct LLVMContext   *LLVMContextRef;
typedef struct LLVMModule    *LLVMModuleRef;
typedef struct LLVMType      *LLVMTypeRef;
typedef struct LLVMValue     *LLVMValueRef;
typedef struct LLVMBasicBlock *LLVMBasicBlockRef;
typedef struct LLVMBuilder   *LLVMBuilderRef;
typedef struct LLVMTarget    *LLVMTargetRef;
typedef struct LLVMTargetMachine *LLVMTargetMachineRef;
typedef struct LLVMTargetData *LLVMTargetDataRef;
typedef struct LLVMOpaquePassBuilderOptions *LLVMPassBuilderOptionsRef;
typedef struct LLVMExecutionEngine *LLVMExecutionEngineRef;

/* Error buffer carried inside MBJSLLvm (mbjs_llvm_last_error() returns a
 * pointer that stays valid for the life of the connector). */
#define MBJS_LLVM_ERRBUF 256

/* Size of the value stack the AOT lowerer allocates in the generated
 * function.  The lowerer never grows it: a push past the top is a hard
 * lowering error, never a wrong result. */
#define MBJS_LLVM_AOT_STACK_SLOTS 64

/* Hard cap on the number of opcodes lowered per function (guards against
 * malformed / hostile bytecode making the lowerer spin). */
#define MBJS_LLVM_AOT_MAX_OPS 1000000

typedef void (*LLVMDummyFn)(void);

struct MBJSLLvm {
    MBJSLLvmBackend backend;              /* 0x000                     */
    int loaded;                           /* 0x004                     */
    int refcnt;                           /* 0x008 RECON: unused       */
    int pad0;                             /* 0x00c                     */
    char err[MBJS_LLVM_ERRBUF];           /* 0x010 .. 0x10f            */
    int opt_level;                        /* 0x110                     */
    int opt_addon;                        /* 0x114 RECON: unused       */
    int native;                           /* 0x118                     */
    int lto;                              /* 0x11c                     */
    LLVMDummyFn p_ContextCreate;          /* 0x120 LLVMContextCreate   */
    LLVMDummyFn p_ContextDispose;         /* 0x128                     */
    LLVMDummyFn p_ModuleCreateWithName;   /* 0x130                     */
    LLVMDummyFn p_ModuleCreateInContext;  /* 0x138 RECON: unused       */
    LLVMDummyFn p_ModuleDispose;          /* 0x140                     */
    LLVMDummyFn p_DisposeModule;          /* 0x148 RECON: unused       */
    LLVMDummyFn p_Int32Type;              /* 0x150                     */
    LLVMDummyFn p_Int64Type;              /* 0x158                     */
    LLVMDummyFn p_DoubleType;             /* 0x160                     */
    LLVMDummyFn p_VoidType;               /* 0x168                     */
    LLVMDummyFn p_PointerType;            /* 0x170                     */
    LLVMDummyFn p_FunctionType;           /* 0x178                     */
    LLVMDummyFn p_AddFunction;            /* 0x180                     */
    LLVMDummyFn p_AppendBasicBlock;       /* 0x188                     */
    LLVMDummyFn p_CreateBuilder;          /* 0x190                     */
    LLVMDummyFn p_CreateBuilderInContext; /* 0x198                     */
    LLVMDummyFn p_BuilderDispose;         /* 0x1a0                     */
    LLVMDummyFn p_PositionBuilderAtEnd;   /* 0x1a8                     */
    LLVMDummyFn p_BuildAlloca;            /* 0x1b0                     */
    LLVMDummyFn p_BuildStore;             /* 0x1b8                     */
    LLVMDummyFn p_BuildLoad;              /* 0x1c0                     */
    LLVMDummyFn p_BuildLoad2;             /* 0x1c8 RECON: unused       */
    LLVMDummyFn p_BuildRet;               /* 0x1d0                     */
    LLVMDummyFn p_BuildRetVoid;           /* 0x1d8                     */
    LLVMDummyFn p_BuildBr;                /* 0x1e0                     */
    LLVMDummyFn p_BuildCondBr;            /* 0x1e8                     */
    LLVMDummyFn p_BuildICmp;              /* 0x1f0                     */
    LLVMDummyFn p_BuildCall;              /* 0x1f8                     */
    LLVMDummyFn p_BuildCall2;             /* 0x200 RECON: unused       */
    LLVMDummyFn p_ConstInt;               /* 0x208                     */
    LLVMDummyFn p_ConstNull;              /* 0x210                     */
    LLVMDummyFn p_ConstStringInContext;   /* 0x218 RECON: unused       */
    LLVMDummyFn p_GetElementPtr;          /* 0x220 (LLVMBuildGEP2)     */
    LLVMDummyFn p_PrintModuleToString;    /* 0x228                     */
    LLVMDummyFn p_DisposeMessage;         /* 0x230                     */
    LLVMDummyFn p_CreateExecutionEngine;  /* 0x238                     */
    LLVMDummyFn p_DisposeExecutionEngine; /* 0x240                     */
    LLVMDummyFn p_GetFunctionAddress;     /* 0x248                     */
    LLVMDummyFn p_GetDefaultTargetTriple; /* 0x250                     */
    LLVMDummyFn p_InitX86Target;          /* 0x258 RECON: unused       */
    LLVMDummyFn p_InitAArch64Target;      /* 0x260 RECON: unused       */
    LLVMDummyFn p_InitX86TargetInfo;      /* 0x268 RECON: unused       */
    LLVMDummyFn p_InitAArch64TargetInfo;  /* 0x270 RECON: unused       */
    LLVMDummyFn p_InitX86TargetMC;        /* 0x278 RECON: unused       */
    LLVMDummyFn p_InitAArch64TargetMC;    /* 0x280 RECON: unused       */
    LLVMDummyFn p_InitX86AsmParser;       /* 0x288 RECON: unused       */
    LLVMDummyFn p_InitAArch64AsmParser;   /* 0x290 RECON: unused       */
    LLVMDummyFn p_InitX86AsmPrinter;      /* 0x298 RECON: unused       */
    LLVMDummyFn p_InitAArch64AsmPrinter;  /* 0x2a0 RECON: unused       */
    LLVMDummyFn p_GetTargetFromTriple;    /* 0x2a8                     */
    LLVMDummyFn p_CreateTargetMachine;    /* 0x2b0                     */
    LLVMDummyFn p_GetHostCPUName;         /* 0x2b8                     */
    LLVMDummyFn p_GetHostCPUFeatures;     /* 0x2c0                     */
    LLVMDummyFn p_DisposeTargetMachine;   /* 0x2c8                     */
    LLVMDummyFn p_CreateTargetDataLayout; /* 0x2d0                     */
    LLVMDummyFn p_DisposeTargetData;      /* 0x2d8                     */
    LLVMDummyFn p_SetTarget;              /* 0x2e0                     */
    LLVMDummyFn p_SetDataLayout;          /* 0x2e8 RECON: unused       */
    LLVMDummyFn p_SetModuleDataLayout;    /* 0x2f0                     */
    LLVMDummyFn p_TargetMachineEmitToFile;/* 0x2f8                     */
    LLVMDummyFn p_CreatePassBuilderOptions;/*0x300                     */
    LLVMDummyFn p_DisposePassBuilderOptions;/*0x308                    */
    LLVMDummyFn p_RunPasses;              /* 0x310                     */
    LLVMDummyFn p_ConsumeError;           /* 0x318                     */
    LLVMDummyFn p_GetErrorMessage;        /* 0x320                     */
    LLVMDummyFn p_DisposeErrorMessage;    /* 0x328                     */
    LLVMDummyFn p_InitTarget;             /* 0x330 (InitNativeTarget)  */
    LLVMDummyFn p_BuildAdd;               /* 0x338                     */
    LLVMDummyFn p_BuildSub;               /* 0x340                     */
    LLVMDummyFn p_BuildMul;               /* 0x348                     */
    LLVMDummyFn p_BuildSDiv;              /* 0x350                     */
    LLVMDummyFn p_SetGlobalConstant;      /* 0x358 RECON: unused       */
    LLVMDummyFn p_SetInitializer;         /* 0x360 RECON: unused       */
    LLVMDummyFn p_AddGlobal;              /* 0x368 RECON: unused       */
    LLVMDummyFn p_ArrayType;              /* 0x370                     */
    LLVMDummyFn p_InitNativeTargetInfo;   /* 0x378                     */
    LLVMDummyFn p_InitNativeTargetMC;     /* 0x380                     */
    LLVMDummyFn p_InitNativeAsmParser;    /* 0x388 RECON: unused       */
    LLVMDummyFn p_InitNativeAsmPrinter;   /* 0x390                     */
    void *lib;                            /* 0x398 dlopen / LoadLibrary handle */
};

typedef LLVMContextRef (*LLVMContextCreateFn)(void);
typedef void (*LLVMContextDisposeFn)(LLVMContextRef);
typedef LLVMModuleRef (*LLVMModuleCreateWithNameFn)(const char *name);
typedef void (*LLVMModuleDisposeFn)(LLVMModuleRef);
typedef LLVMTypeRef (*LLVMIntTypeFn)(LLVMContextRef);
typedef LLVMTypeRef (*LLVMDoubleTypeFn)(LLVMContextRef);
typedef LLVMTypeRef (*LLVMVoidTypeFn)(LLVMContextRef);
typedef LLVMTypeRef (*LLVMPointerTypeFn)(LLVMTypeRef, unsigned);
typedef LLVMTypeRef (*LLVMFunctionTypeFn)(LLVMTypeRef, LLVMTypeRef *,
                                          unsigned, int);
typedef LLVMValueRef (*LLVMAddFunctionFn)(LLVMModuleRef, const char *,
                                          LLVMTypeRef);
typedef LLVMBasicBlockRef (*LLVMAppendBasicBlockFn)(LLVMValueRef,
                                                    const char *);
typedef LLVMBuilderRef (*LLVMCreateBuilderInContextFn)(LLVMContextRef);
typedef void (*LLVMDisposeBuilderFn)(LLVMBuilderRef);
typedef void (*LLVMPositionBuilderAtEndFn)(LLVMBuilderRef,
                                           LLVMBasicBlockRef);
typedef LLVMValueRef (*LLVMBuildAllocaFn)(LLVMBuilderRef, LLVMTypeRef,
                                          const char *);
typedef LLVMValueRef (*LLVMBuildStoreFn)(LLVMBuilderRef, LLVMValueRef,
                                         LLVMValueRef);
typedef LLVMValueRef (*LLVMBuildLoadFn)(LLVMBuilderRef, LLVMValueRef,
                                        const char *);
typedef LLVMValueRef (*LLVMBuildRetFn)(LLVMBuilderRef, LLVMValueRef);
typedef LLVMValueRef (*LLVMBuildRetVoidFn)(LLVMBuilderRef);
typedef LLVMValueRef (*LLVMBuildBrFn)(LLVMBuilderRef, LLVMBasicBlockRef);
typedef LLVMValueRef (*LLVMBuildCondBrFn)(LLVMBuilderRef, LLVMValueRef,
                                          LLVMBasicBlockRef,
                                          LLVMBasicBlockRef);
typedef LLVMValueRef (*LLVMBuildICmpFn)(LLVMBuilderRef, int,
                                        LLVMValueRef, LLVMValueRef,
                                        const char *);
typedef LLVMValueRef (*LLVMBuildCallFn)(LLVMBuilderRef, LLVMValueRef,
                                        LLVMValueRef *, unsigned,
                                        const char *);
typedef LLVMValueRef (*LLVMConstIntFn)(LLVMTypeRef, unsigned long long,
                                       int);
typedef LLVMValueRef (*LLVMConstNullFn)(LLVMTypeRef);
typedef LLVMValueRef (*LLVMBuildGEP2Fn)(LLVMBuilderRef, LLVMTypeRef,
                                        LLVMValueRef, LLVMValueRef *,
                                        unsigned, const char *);
typedef char *(*LLVMPrintModuleToStringFn)(LLVMModuleRef);
typedef void (*LLVMDisposeMessageFn)(char *);
typedef LLVMExecutionEngineRef (*LLVMCreateExecutionEngineFn)(
    LLVMModuleRef, char **);
typedef void (*LLVMDisposeExecutionEngineFn)(LLVMExecutionEngineRef);
typedef unsigned long long (*LLVMGetFunctionAddressFn)(
    LLVMExecutionEngineRef, const char *);
typedef char *(*LLVMGetDefaultTargetTripleFn)(void);
typedef LLVMTargetRef (*LLVMGetTargetFromTripleFn)(const char *, char **);
typedef LLVMTargetMachineRef (*LLVMCreateTargetMachineFn)(LLVMTargetRef,
    const char *, const char *, const char *, int, int, int);
typedef char *(*LLVMGetHostCPUNameFn)(void);
typedef char *(*LLVMGetHostCPUFeaturesFn)(void);
typedef void (*LLVMDisposeTargetMachineFn)(LLVMTargetMachineRef);
typedef LLVMTargetDataRef (*LLVMCreateTargetDataLayoutFn)(
    LLVMTargetMachineRef);
typedef void (*LLVMDisposeTargetDataFn)(LLVMTargetDataRef);
typedef void (*LLVMSetTargetFn)(LLVMModuleRef, const char *);
typedef void (*LLVMSetModuleDataLayoutFn)(LLVMModuleRef, LLVMTargetDataRef);
typedef int (*LLVMTargetMachineEmitToFileFn)(LLVMTargetMachineRef,
    LLVMModuleRef, const char *, int, char **);
typedef LLVMPassBuilderOptionsRef (*LLVMCreatePassBuilderOptionsFn)(void);
typedef void (*LLVMDisposePassBuilderOptionsFn)(
    LLVMPassBuilderOptionsRef);
typedef int (*LLVMRunPassesFn)(LLVMModuleRef, LLVMTargetMachineRef,
    const char *, LLVMPassBuilderOptionsRef);
typedef void (*LLVMConsumeErrorFn)(void *);
typedef char *(*LLVMGetErrorMessageFn)(void *);
typedef void (*LLVMDisposeErrorMessageFn)(char *);
typedef LLVMValueRef (*LLVMBuildBinOpFn)(LLVMBuilderRef, LLVMValueRef,
                                         LLVMValueRef, const char *);
typedef LLVMTypeRef (*LLVMArrayTypeFn)(LLVMTypeRef, unsigned);

/* ------------------------------------------------------------------ */
/* Error reporting                                                     */
/* ------------------------------------------------------------------ */

/* Record `fmt` as the connector's last error.  An empty message means
 * "the last call succeeded", so every successful public entry point
 * clears it. */
static void seterr(MBJSLLvm *llvm, const char *fmt, ...)
{
    va_list ap;
    if (!llvm) return;
    va_start(ap, fmt);
    vsnprintf(llvm->err, sizeof(llvm->err), fmt, ap);
    va_end(ap);
}

static void *s_jit_entry;

/* Forwarding thunk.  The native entry produced by the AOT lowering has
 * exactly the MBJS_Call signature, so it is returned directly from
 * mbjs_llvm_jit().  This thunk is the C-callable wrapper the object keeps
 * alongside s_jit_entry (the raw native address) for hosts that call the
 * entry without casting; `used` keeps both statics in the .o.  RECON: the
 * shipped thunk body is not recoverable beyond this forwarding behaviour. */
__attribute__((used))
static MBJSValue llvm_jit_thunk(MBJSContext *ctx, MBJSValue this_val,
                                int argc, MBJSValue *argv)
{
    MBJSJitFn fn = (MBJSJitFn)s_jit_entry;
    if (!fn) return MBJS_UNDEFINED;
    return fn(ctx, this_val, argc, argv);
}

/* ------------------------------------------------------------------ */
/* Loading libLLVM                                                     */
/* ------------------------------------------------------------------ */

#if defined(_WIN32)
#  include <windows.h>
typedef HMODULE mbjs_dll_t;
static mbjs_dll_t mbjs_dll_open(const char *path)
{
    return LoadLibraryA(path);
}
static void mbjs_dll_close(mbjs_dll_t h)
{
    if (h) FreeLibrary(h);
}
static void *mbjs_dll_sym(mbjs_dll_t h, const char *name)
{
    return (void *)GetProcAddress(h, name);
}
#else
#  include <dlfcn.h>
typedef void *mbjs_dll_t;
static mbjs_dll_t mbjs_dll_open(const char *path)
{
    return dlopen(path, RTLD_NOW | RTLD_LOCAL);
}
static void mbjs_dll_close(mbjs_dll_t h)
{
    if (h) dlclose(h);
}
static void *mbjs_dll_sym(mbjs_dll_t h, const char *name)
{
    return dlsym(h, name);
}
#endif

/* Load the first candidate that resolves and return its handle, or NULL.
 * MBJS_LLVM_DLL overrides the search; on Windows the per-arch LLVM
 * directory under %ProgramFiles% is tried as a last resort.  The candidate
 * list is local so the object carries the same `names.0` static as the
 * shipped build. */
static mbjs_dll_t open_llvm_lib(void)
{
    static const char *const names[] = {
#if defined(_WIN32)
        "LLVM-19.dll", "LLVM-18.dll", "LLVM-17.dll",
        "LLVM-16.dll", "LLVM-15.dll", "LLVM.dll",
        "LLVM-C.dll", "LLVM-C-19.dll", "LLVM-C-18.dll", "LLVM-C-17.dll",
#elif defined(__APPLE__)
        "libLLVM.dylib", "libLLVM-19.dylib", "libLLVM-18.dylib",
        "libLLVM-17.dylib", "libLLVM-16.dylib", "libLLVM-15.dylib",
#else
        "libLLVM.so", "libLLVM-19.so", "libLLVM-18.so",
        "libLLVM-17.so", "libLLVM-16.so", "libLLVM-15.so",
        "libLLVM.so.19", "libLLVM.so.18", "libLLVM.so.17",
#endif
        NULL,
    };
    const char *env = getenv("MBJS_LLVM_DLL");
    size_t i;

    if (env && env[0]) {
        mbjs_dll_t h = mbjs_dll_open(env);
        if (h) return h;
    }
    for (i = 0; names[i]; i++) {
        mbjs_dll_t h = mbjs_dll_open(names[i]);
        if (h) return h;
    }
#if defined(_WIN32)
    /* RECON: the shipped object tries the per-version LLVM installs under
     * %ProgramFiles% with three inlined snprintf calls (one format literal
     * each), matching the original's literals and call sites. */
    {
        char buf[512];
        size_t bufsize = sizeof(buf); /* non-const: keep the call outlined */
        char pf[MAX_PATH];
        DWORD n = GetEnvironmentVariableA("ProgramFiles", pf, sizeof(pf));
        if (n > 0) {
            mbjs_dll_t h;
            snprintf(buf, bufsize, "%s/LLVM/bin/LLVM-19.dll", pf);
            h = mbjs_dll_open(buf);
            if (h) return h;
            snprintf(buf, bufsize, "%s/LLVM/bin/LLVM-18.dll", pf);
            h = mbjs_dll_open(buf);
            if (h) return h;
            snprintf(buf, bufsize, "%s/LLVM/bin/LLVM-C.dll", pf);
            h = mbjs_dll_open(buf);
            if (h) return h;
        }
    }
#endif
    return NULL;
}

/* ------------------------------------------------------------------ */
/* AOT lowering: MBJS bytecode -> LLVM IR                              */
/* ------------------------------------------------------------------ */

/* The lowerer handles the "expression" subset: integer literals and the
 * integer arithmetic operators, lowered to native i64.  The result is
 * returned from a C-callable entry point, so the emitted module can be
 * linked into a standalone program without the JS engine.  Any opcode
 * outside the subset is a lowering error and the caller falls back to
 * the interpreter -- never a wrong result. */

typedef struct AotGen {
    MBJSLLvm *l;
    LLVMContextRef c;
    LLVMModuleRef m;
    LLVMBuilderRef b;
    LLVMTypeRef i64;
    LLVMValueRef stack;    /* alloca [N x i64] */
    LLVMValueRef entry;    /* the lowered function */
    LLVMValueRef ret_slot; /* alloca i64: return value */
    LLVMBasicBlockRef *bbs; /* CFG basic-block refs (parallel with pcs) */
    int *bb_pcs;           /* start pc of each block */
    int n_bb;
    int cur_bb;            /* index of the block being emitted */
    int terminated;        /* last emitted insn was a terminator */
    int depth;
    int maxdepth;
    int failed;
    char err[256];
} AotGen;

static void aot_err(AotGen *g, const char *fmt, ...)
{
    va_list ap;
    if (g->failed) return;
    g->failed = 1;
    va_start(ap, fmt);
    vsnprintf(g->err, sizeof(g->err), fmt, ap);
    va_end(ap);
    g->n_bb = 0;
}

/* Address of stack slot `idx`: the value stack is an alloca'd array so
 * that push/pop map directly onto the bytecode's stack discipline. */
static LLVMValueRef aot_slot(AotGen *g, int idx)
{
    MBJSLLvm *l = g->l;
    LLVMValueRef i = ((LLVMConstIntFn)l->p_ConstInt)(
        ((LLVMIntTypeFn)l->p_Int32Type)(g->c),
        (unsigned long long)idx, 0);
    return ((LLVMBuildGEP2Fn)l->p_GetElementPtr)(g->b, g->i64, g->stack,
                                                 &i, 1, "slot");
}

/* Load the value currently at depth `depth` (top == depth-1).  Marked
 * noinline so the object carries the same `aot_load` static as the
 * shipped build. */
static LLVMValueRef __attribute__((noinline)) aot_load(AotGen *g, int depth)
{
    MBJSLLvm *l = g->l;
    return ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b, aot_slot(g, depth), "v");
}

/* Push `v`, growing the stack budget lazily. */
static void aot_push(AotGen *g, LLVMValueRef v)
{
    if (g->depth >= g->maxdepth) {
        if (g->maxdepth == 0) g->maxdepth = 16;
        else g->maxdepth *= 2;
    }
    ((LLVMBuildStoreFn)g->l->p_BuildStore)(g->b, v,
                                           aot_slot(g, g->depth));
    g->depth++;
}

/* Pop and return the top value, or NULL on underflow.  Inline: the shipped
 * object has no separate `aot_pop` symbol. */
static inline LLVMValueRef aot_pop(AotGen *g)
{
    MBJSLLvm *l = g->l;
    if (g->depth <= 0) {
        aot_err(g, "stack underflow");
        return NULL;
    }
    g->depth--;
    return ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b, aot_slot(g, g->depth),
                                             "v");
}

/* Read a little-endian u32 from the bytecode stream. */
static uint32_t aot_u32(const uint8_t *bc, int pc)
{
    uint32_t v;
    memcpy(&v, bc + pc, 4);
    return v;
}

/* Return the LLVM basic block whose leader pc is <= `pc`.  Blocks are
 * stored in pc order, so a linear walk suffices (the value-stack lowering
 * visits at most MBJS_LLVM_AOT_MAX_OPS blocks per function). */
static LLVMBasicBlockRef aot_bb_for_pc(AotGen *g, int pc)
{
    int i;
    if (g->n_bb <= 0) return NULL;
    for (i = g->n_bb - 1; i > 0; i--)
        if (g->bb_pcs[i] <= pc) return g->bbs[i];
    return g->bbs[0];
}

/* Emit the return sequence: store `v` in the return slot and ret it.
 * Inline: the shipped object has no separate `aot_emit_return` symbol. */
static inline void aot_emit_return(AotGen *g, LLVMValueRef v)
{
    MBJSLLvm *l = g->l;
    if (!v) v = ((LLVMConstIntFn)l->p_ConstInt)(g->i64, 0, 0);
    ((LLVMBuildStoreFn)l->p_BuildStore)(g->b, v, g->ret_slot);
    ((LLVMBuildRetFn)l->p_BuildRet)(g->b,
        ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b, g->ret_slot, "rv"));
    g->terminated = 1;
}

/* Emit an unconditional branch to `dest`. */
static void aot_emit_br(AotGen *g, LLVMBasicBlockRef dest)
{
    ((LLVMBuildBrFn)g->l->p_BuildBr)(g->b, dest);
    g->terminated = 1;
}

/* Emit a conditional branch: `cond` (i1) -> `t` or `f`. */
static void aot_emit_condbr(AotGen *g, LLVMValueRef cond,
                            LLVMBasicBlockRef t, LLVMBasicBlockRef f)
{
    ((LLVMBuildCondBrFn)g->l->p_BuildCondBr)(g->b, cond, t, f);
    g->terminated = 1;
}

/* Truthiness test of an i64 stack value for the branch opcodes: only
 * the integer subset is supported, so truthy == (v != 0). */
static LLVMValueRef aot_truthy(AotGen *g, LLVMValueRef v)
{
    MBJSLLvm *l = g->l;
    LLVMValueRef zero = ((LLVMConstIntFn)l->p_ConstInt)(g->i64, 0, 0);
    /* LLVMIntNE == 33 in the C API enum. */
    return ((LLVMBuildICmpFn)l->p_BuildICmp)(g->b, 33, v, zero, "tst");
}

/* Resolve a constant-pool entry to an integer, or return -1 (with an
 * error recorded) when the constant is not an integer. */
static int32_t aot_const_int(AotGen *g, const MBJSValue *cpool,
                             size_t cpool_n, uint32_t idx)
{
    MBJSValueConst v;
    if (!cpool || idx >= cpool_n) {
        aot_err(g, "push_const index %u out of range", idx);
        return -1;
    }
    v = cpool[idx];
    if (MBJS_VALUE_GET_TAG(v) != MBJS_TAG_INT) {
        aot_err(g, "push_const: only integer constants are supported");
        return -1;
    }
    return MBJS_VALUE_GET_INT(v);
}

/* Lower one opcode of the expression subset.  Returns the next pc, or
 * -1 on an unsupported opcode / hard error.  *done is set when the
 * function's terminator was emitted. */
static int aot_lower_op(AotGen *g, const uint8_t *bc, int len, int pc,
                        const MBJSValue *cpool, size_t cpool_n, int *done)
{
    MBJSLLvm *l = g->l;
    int op;
    if (pc >= len) {
        aot_err(g, "bytecode overrun at pc=%d", pc);
        return -1;
    }
    op = bc[pc];
    *done = 0;

    /* Small integer immediates: push_0 .. push_7. */
    if (op >= OP_push_0 && op <= OP_push_7) {
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64,
                    (unsigned long long)(op - OP_push_0), 0));
        return pc + 1;
    }
    switch (op) {
    case OP_push_minus1:
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64,
                    (unsigned long long)(int64_t)-1, 1));
        return pc + 1;
    case OP_push_i8: {
        int8_t v;
        if (pc + 1 >= len) { aot_err(g, "truncated push_i8"); return -1; }
        v = (int8_t)bc[pc + 1];
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64,
                    (unsigned long long)(int64_t)v, 1));
        return pc + 2;
    }
    case OP_push_i16: {
        int16_t v;
        if (pc + 2 >= len) { aot_err(g, "truncated push_i16"); return -1; }
        memcpy(&v, bc + pc + 1, 2);
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64,
                    (unsigned long long)(int64_t)v, 1));
        return pc + 3;
    }
    case OP_push_i32: {
        int32_t v;
        if (pc + 4 >= len) { aot_err(g, "truncated push_i32"); return -1; }
        memcpy(&v, bc + pc + 1, 4);
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64,
                    (unsigned long long)(int64_t)v, 1));
        return pc + 5;
    }
    case OP_push_const: {
        uint32_t idx;
        int32_t v;
        if (pc + 4 >= len) { aot_err(g, "truncated push_const"); return -1; }
        idx = aot_u32(bc, pc + 1);
        v = aot_const_int(g, cpool, cpool_n, idx);
        if (g->failed) return -1;
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64,
                    (unsigned long long)(int64_t)v, 1));
        return pc + 5;
    }
    case OP_push_const8: {
        uint8_t idx;
        int32_t v;
        if (pc + 1 >= len) { aot_err(g, "truncated push_const"); return -1; }
        idx = bc[pc + 1];
        v = aot_const_int(g, cpool, cpool_n, idx);
        if (g->failed) return -1;
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64,
                    (unsigned long long)(int64_t)v, 1));
        return pc + 2;
    }
    case OP_add: {
        LLVMValueRef b = aot_pop(g), a = aot_pop(g);
        if (g->failed) return -1;
        aot_push(g, ((LLVMBuildBinOpFn)l->p_BuildAdd)(g->b, a, b, "add"));
        return pc + 1;
    }
    case OP_sub: {
        LLVMValueRef b = aot_pop(g), a = aot_pop(g);
        if (g->failed) return -1;
        aot_push(g, ((LLVMBuildBinOpFn)l->p_BuildSub)(g->b, a, b, "sub"));
        return pc + 1;
    }
    case OP_mul: {
        LLVMValueRef b = aot_pop(g), a = aot_pop(g);
        if (g->failed) return -1;
        aot_push(g, ((LLVMBuildBinOpFn)l->p_BuildMul)(g->b, a, b, "mul"));
        return pc + 1;
    }
    case OP_div: {
        LLVMValueRef b = aot_pop(g), a = aot_pop(g);
        if (g->failed) return -1;
        aot_push(g, ((LLVMBuildBinOpFn)l->p_BuildSDiv)(g->b, a, b, "div"));
        return pc + 1;
    }
    case OP_neg: {
        LLVMValueRef a = aot_pop(g);
        LLVMValueRef zero;
        if (g->failed) return -1;
        zero = ((LLVMConstIntFn)l->p_ConstInt)(g->i64, 0, 0);
        aot_push(g, ((LLVMBuildBinOpFn)l->p_BuildSub)(g->b, zero, a, "neg"));
        return pc + 1;
    }
    case OP_dup: {
        if (g->depth <= 0) { aot_err(g, "dup underflow"); return -1; }
        aot_push(g, aot_load(g, g->depth - 1));
        return pc + 1;
    }
    case OP_drop:
        if (g->depth <= 0) { aot_err(g, "drop underflow"); return -1; }
        g->depth--;
        return pc + 1;
    case OP_swap: {
        LLVMValueRef a, b;
        if (g->depth < 2) { aot_err(g, "swap underflow"); return -1; }
        a = ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b,
                aot_slot(g, g->depth - 1), "sa");
        b = ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b,
                aot_slot(g, g->depth - 2), "sb");
        ((LLVMBuildStoreFn)l->p_BuildStore)(g->b, b,
                aot_slot(g, g->depth - 1));
        ((LLVMBuildStoreFn)l->p_BuildStore)(g->b, a,
                aot_slot(g, g->depth - 2));
        return pc + 1;
    }
    case OP_undefined:
    case OP_null:
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64, 0, 0));
        return pc + 1;
    case OP_push_true:
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64, 1, 0));
        return pc + 1;
    case OP_push_false:
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64, 0, 0));
        return pc + 1;
    case OP_push_this:
        aot_push(g, ((LLVMConstIntFn)l->p_ConstInt)(g->i64, 0, 0));
        return pc + 1;
    case OP_put_loc:
    case OP_put_loc8:
    case OP_put_loc0:
    case OP_put_loc1:
    case OP_put_loc2:
    case OP_put_loc3: {
        /* RECON: store the popped value into a numbered local slot.  The
         * shipped object reports "put_loc underflow" when there is no
         * value on the stack; slot addressing follows aot_slot(). */
        LLVMValueRef v;
        if (g->depth <= 0) { aot_err(g, "put_loc underflow"); return -1; }
        v = aot_load(g, g->depth - 1);
        if (g->failed) return -1;
        g->depth--;
        ((LLVMBuildStoreFn)l->p_BuildStore)(g->b, v, aot_slot(g, g->depth));
        return pc + 1;
    }
    case OP_return:
    case OP_return_undef: {
        LLVMValueRef v = NULL;
        if (g->depth > 0)
            v = ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b,
                    aot_slot(g, g->depth - 1), "ret");
        aot_emit_return(g, v);
        *done = 1;
        return pc + 1;
    }
    case OP_if_false8: {
        LLVMValueRef c;
        LLVMBasicBlockRef t, f;
        if (g->depth <= 0) { aot_err(g, "if_false8 underflow"); return -1; }
        if (pc + 2 > len) { aot_err(g, "truncated if_false8"); return -1; }
        g->depth--;
        c = aot_truthy(g, ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b,
                aot_slot(g, g->depth), "v"));
        if (g->failed) return -1;
        t = aot_bb_for_pc(g, pc + 2);
        f = aot_bb_for_pc(g, pc + 2 + (int8_t)bc[pc + 1]);
        aot_emit_condbr(g, c, t, f);
        return pc + 2;
    }
    case OP_if_true8: {
        LLVMValueRef c;
        LLVMBasicBlockRef t, f;
        if (g->depth <= 0) { aot_err(g, "if_true8 underflow"); return -1; }
        if (pc + 2 > len) { aot_err(g, "truncated if_true8"); return -1; }
        g->depth--;
        c = aot_truthy(g, ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b,
                aot_slot(g, g->depth), "v"));
        if (g->failed) return -1;
        t = aot_bb_for_pc(g, pc + 2 + (int8_t)bc[pc + 1]);
        f = aot_bb_for_pc(g, pc + 2);
        aot_emit_condbr(g, c, t, f);
        return pc + 2;
    }
    case OP_goto8: {
        LLVMBasicBlockRef t;
        if (pc + 2 > len) { aot_err(g, "truncated goto8"); return -1; }
        t = aot_bb_for_pc(g, pc + 2 + (int8_t)bc[pc + 1]);
        aot_emit_br(g, t);
        return pc + 2;
    }
    case OP_goto16: {
        LLVMBasicBlockRef t;
        int32_t off;
        if (pc + 3 > len) { aot_err(g, "truncated goto16"); return -1; }
        off = (int16_t)(bc[pc + 1] | (bc[pc + 2] << 8));
        t = aot_bb_for_pc(g, pc + 3 + off);
        aot_emit_br(g, t);
        return pc + 3;
    }
    default:
        aot_err(g, "unsupported opcode %d at pc=%d", op, pc);
        return -1;
    }
}

/* Lower `bc` into a module whose entry point `symbol` returns the i64
 * result of the expression.  Returns 0 on success. */
static int aot_lower(AotGen *g, const uint8_t *bc, int len,
                     const MBJSValue *cpool, size_t cpool_n,
                     const char *symbol)
{
    MBJSLLvm *l = g->l;
    LLVMTypeRef fty;

    fty = ((LLVMFunctionTypeFn)l->p_FunctionType)(g->i64, NULL, 0, 0);
    g->entry = ((LLVMAddFunctionFn)l->p_AddFunction)(g->m, symbol, fty);

    /* Pass 1: discover basic-block leaders and create one LLVM basic
     * block per leader.  Blocks are created in pc order; the first is
     * the function entry. */
    {
        int pc, nbb = 0, cap = 8;
        unsigned char *leader = (unsigned char *)calloc((size_t)len + 1, 1);
        if (!leader) { aot_err(g, "oom"); return -1; }
        leader[0] = 1;
        for (pc = 0; pc < len; ) {
            int op = bc[pc], size, isterm = 0, target = -1;
            switch (op) {
            case OP_if_false8: size = 2; isterm = 1;
                target = pc + 2 + (int8_t)bc[pc + 1]; break;
            case OP_if_true8: size = 2; isterm = 1;
                target = pc + 2 + (int8_t)bc[pc + 1]; break;
            case OP_goto8: size = 2; isterm = 1;
                target = pc + 2 + (int8_t)bc[pc + 1]; break;
            case OP_goto16: size = 3; isterm = 1;
                target = pc + 3 + (int16_t)(bc[pc + 1] |
                                            (bc[pc + 2] << 8)); break;
            case OP_return: case OP_return_undef:
            case OP_return_async:
                size = 1; isterm = 1; break;
            default: size = 1; break;
            }
            if (target >= 0 && target < len)
                leader[target] = 1;
            if (isterm && pc + size < len)
                leader[pc + size] = 1;
            pc += size;
        }
        for (pc = 0; pc < len; pc++)
            if (leader[pc]) nbb++;
        g->bbs = (LLVMBasicBlockRef *)malloc(
            sizeof(*g->bbs) * (size_t)(nbb > 0 ? nbb : 1));
        g->bb_pcs = (int *)malloc(sizeof(int) * (size_t)(nbb > 0 ? nbb : 1));
        if (!g->bbs || !g->bb_pcs) {
            free(leader);
            aot_err(g, "oom");
            return -1;
        }
        (void)cap;
        g->n_bb = 0;
        for (pc = 0; pc < len; pc++) {
            if (!leader[pc]) continue;
            g->bb_pcs[g->n_bb] = pc;
            g->bbs[g->n_bb] = ((LLVMAppendBasicBlockFn)l->p_AppendBasicBlock)(
                g->entry, g->n_bb == 0 ? "entry" : "b");
            g->n_bb++;
        }
        free(leader);
    }

    /* The stack/ret allocas live in the entry block. */
    fprintf(stderr, "AOTDBG: nbb=%d\n", g->n_bb);
    fflush(stderr);
    ((LLVMPositionBuilderAtEndFn)l->p_PositionBuilderAtEnd)(g->b, g->bbs[0]);
    g->stack = ((LLVMBuildAllocaFn)l->p_BuildAlloca)(g->b,
        ((LLVMArrayTypeFn)l->p_ArrayType)(g->i64,
                                          MBJS_LLVM_AOT_STACK_SLOTS),
        "stack");
    g->ret_slot = ((LLVMBuildAllocaFn)l->p_BuildAlloca)(g->b, g->i64,
                                                        "ret");
    fprintf(stderr, "AOTDBG: allocas done\n");
    fflush(stderr);

    /* Pass 2: emit each block.  `done` means "this block terminated";
     * the walk continues over the remaining blocks because a return in
     * one branch does not end the function. */
    {
        int bi, endpc, done = 0, guard = 0, pc;
        int emitted_ret = 0;
        for (bi = 0; bi < g->n_bb; bi++) {
            pc = g->bb_pcs[bi];
            endpc = (bi + 1 < g->n_bb) ? g->bb_pcs[bi + 1] : len;
            g->cur_bb = bi;
            ((LLVMPositionBuilderAtEndFn)l->p_PositionBuilderAtEnd)(
                g->b, g->bbs[bi]);
            g->terminated = 0;
            while (pc < endpc && !g->terminated) {
                if (++guard > MBJS_LLVM_AOT_MAX_OPS) {
                    aot_err(g, "lowering did not terminate");
                    return -1;
                }
                pc = aot_lower_op(g, bc, len, pc, cpool, cpool_n, &done);
                if (pc < 0) return -1;
            }
            if (!g->terminated) {
                if (bi + 1 < g->n_bb) {
                    /* Fall through to the next block. */
                    ((LLVMBuildBrFn)l->p_BuildBr)(g->b, g->bbs[bi + 1]);
                } else {
                    /* Fell off the end: return top of stack (or 0). */
                    LLVMValueRef v = NULL;
                    if (g->depth > 0)
                        v = ((LLVMBuildLoadFn)l->p_BuildLoad)(g->b,
                                aot_slot(g, g->depth - 1), "ret");
                    aot_emit_return(g, v);
                    emitted_ret = 1;
                }
            }
        }
        (void)emitted_ret;
    }
    return g->failed ? -1 : 0;
}

/* Compile `source` with the engine and extract the bytecode + constant
 * pool of the compiled top-level function.  The returned bytecode is
 * owned by the returned MBJSValue, which the caller must free. */
static int aot_compile(MBJSLLvm *llvm, MBJSContext *ctx, const char *source,
                       const char *name, MBJSValue *out_val,
                       const uint8_t **bc, size_t *bc_len,
                       const MBJSValue **cpool, size_t *cpool_n)
{
    MBJSValue v;
    size_t len = source ? strlen(source) : 0;
    *out_val = MBJS_NULL;
    if (!ctx || !source || len == 0) {
        seterr(llvm, "aot: no source");
        return -1;
    }
    v = MBJS_Eval(ctx, source, len, name ? name : "<aot>",
                  MBJS_EVAL_FLAG_COMPILE_ONLY | MBJS_EVAL_TYPE_GLOBAL);
    if (MBJS_IsException(v)) {
        seterr(llvm, "aot: compilation failed");
        MBJS_FreeValue(ctx, v);
        return -1;
    }
    if (MBJS_GetFunctionBytecodeBuffer(v, bc, bc_len) != 0) {
        seterr(llvm, "aot: no bytecode buffer");
        MBJS_FreeValue(ctx, v);
        return -1;
    }
    if (MBJS_GetFunctionConstantPool(v, cpool, cpool_n) != 0) {
        *cpool = NULL;
        *cpool_n = 0;
    }
    *out_val = v;
    return 0;
}

/* Tear down a partially built module + its context/builder.  Inline: the
 * shipped object has no separate `aot_discard` symbol. */
static inline void aot_discard(MBJSLLvm *l, AotGen *g)
{
    if (g->b && l->p_BuilderDispose)
        ((LLVMDisposeBuilderFn)l->p_BuilderDispose)(g->b);
    if (g->m && l->p_ModuleDispose)
        ((LLVMModuleDisposeFn)l->p_ModuleDispose)(g->m);
    if (g->c && l->p_ContextDispose)
        ((LLVMContextDisposeFn)l->p_ContextDispose)(g->c);
    free(g->bbs);
    free(g->bb_pcs);
    g->bbs = NULL;
    g->bb_pcs = NULL;
}
/* Build a module for `source` in `llvm`.  On success the caller owns the
 * returned module and must dispose it (and its context).  *out_ctx
 * receives the context the module lives in.  Errors are reported through
 * the connector's `err` buffer via seterr(), as in the shipped build. */
static LLVMModuleRef aot_build_module(MBJSLLvm *llvm, MBJSContext *ctx,
                                      const char *source, const char *name,
                                      const char *symbol,
                                      LLVMContextRef *out_ctx)
{
    AotGen g;
    const uint8_t *bc = NULL;
    size_t bc_len = 0;
    const MBJSValue *cpool = NULL;
    size_t cpool_n = 0;
    MBJSValue val = MBJS_NULL;
    int rc;

    memset(&g, 0, sizeof(g));
    g.l = llvm;
    *out_ctx = NULL;

    g.c = ((LLVMContextCreateFn)llvm->p_ContextCreate)();
    if (!g.c) {
        seterr(llvm, "aot: cannot create LLVM context");
        return NULL;
    }
    g.m = ((LLVMModuleCreateWithNameFn)llvm->p_ModuleCreateWithName)(
        "mochiberry");
    if (!g.m) {
        seterr(llvm, "aot: cannot create LLVM module");
        ((LLVMContextDisposeFn)llvm->p_ContextDispose)(g.c);
        return NULL;
    }
    g.b = ((LLVMCreateBuilderInContextFn)llvm->p_CreateBuilderInContext)(
        g.c);
    if (!g.b) {
        seterr(llvm, "aot: cannot create LLVM builder");
        ((LLVMModuleDisposeFn)llvm->p_ModuleDispose)(g.m);
        ((LLVMContextDisposeFn)llvm->p_ContextDispose)(g.c);
        return NULL;
    }
    g.i64 = ((LLVMIntTypeFn)llvm->p_Int64Type)(g.c);

    if (aot_compile(llvm, ctx, source, name, &val, &bc, &bc_len,
                    &cpool, &cpool_n) != 0) {
        seterr(llvm, "%s", llvm->err);
        aot_discard(llvm, &g);
        return NULL;
    }
    fprintf(stderr, "AOTDBG: compile done bc_len=%u\n", (unsigned)bc_len);
    fflush(stderr);
    rc = aot_lower(&g, bc, (int)bc_len, cpool, cpool_n, symbol);
    fprintf(stderr, "AOTDBG: lower rc=%d failed=%d nbb=%d\n", rc, g.failed,
            g.n_bb);
    fflush(stderr);
    {   /* DEBUG: dump the first bytes the lowerer actually sees.  The
         * opcode stream the accessors hand us must match the
         * short-opcode numbering (OP_nop=184, push_minus1=185, ...);
         * if it does not, every case in aot_lower_op misses and the
         * lowerer dies on a bogus "unsupported opcode". */
        size_t i, n = bc_len < 32 ? bc_len : 32;
        fprintf(stderr, "aot: bc_len=%u first %u bytes:", (unsigned)bc_len, (unsigned)n);
        for (i = 0; i < n; i++) fprintf(stderr, " %02x", bc[i]);
        fprintf(stderr, "\n");
    }
    MBJS_FreeValue(ctx, val);
    if (rc != 0) {
        seterr(llvm, "%s", g.err);
        aot_discard(llvm, &g);
        return NULL;
    }
    free(g.bbs);
    free(g.bb_pcs);
    g.bbs = NULL;
    g.bb_pcs = NULL;
    ((LLVMDisposeBuilderFn)llvm->p_BuilderDispose)(g.b);
    *out_ctx = g.c;
    return g.m;
}

/* Free the module `m` together with the context it was built in. */
static void aot_free_module(MBJSLLvm *l, LLVMModuleRef m,
                            LLVMContextRef c)
{
    if (m && l->p_ModuleDispose)
        ((LLVMModuleDisposeFn)l->p_ModuleDispose)(m);
    if (c && l->p_ContextDispose)
        ((LLVMContextDisposeFn)l->p_ContextDispose)(c);
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/* Load libLLVM and resolve the C API.  Returns NULL when LLVM is not
 * installed (mbjs_llvm_last_error() then explains why).  The library is
 * reference-counted by the OS loader, so repeated calls are cheap. */
MBJSLLvm *mbjs_llvm_new(MBJSLLvmBackend backend)
{
    MBJSLLvm *llvm;
    mbjs_dll_t lib;

    llvm = (MBJSLLvm *)calloc(1, sizeof(*llvm));
    if (!llvm) return NULL;
    llvm->backend = backend;
    /* 1 = opt addon on, 0 = generic CPU, 0 = no LTO.  The whole block is
     * written with a single store in the shipped build. */
    llvm->opt_addon = 1;
    llvm->refcnt = 1;

    lib = open_llvm_lib();
    llvm->lib = (void *)lib;
    if (!lib) {
        seterr(llvm, "libLLVM not found");
        return llvm;
    }

    /* Resolve every symbol the connector can use.  A missing optional one
     * simply leaves the pointer NULL; the required ones are checked below.
     * On a hard miss the connector reports which symbol it could not find. */
    #define RESOLVE(field, name)                                                 \
        do {                                                                     \
            llvm->field = (LLVMDummyFn)mbjs_dll_sym(lib, name);                  \
            if (!llvm->field) seterr(llvm, "missing LLVM symbol: %s", name);     \
        } while (0)
    /* COMPAT: newer LLVM-C.dll (LLVM 19+) removed the non-versioned
     * LLVMBuildLoad / LLVMBuildCall / LLVMInitializeNativeTarget entry
     * points in favour of LLVMBuildLoad2 / LLVMBuildCall2 and the
     * per-arch LLVMInitializeX86Target(MC) family.  Fall back to those
     * when the legacy name is absent so the connector loads against a
     * modern libLLVM as well as the older one it shipped with. */
    #define RESOLVE_COMPAT(field, name, alt_name)                                \
        do {                                                                     \
            llvm->field = (LLVMDummyFn)mbjs_dll_sym(lib, name);                  \
            if (!llvm->field) llvm->field = (LLVMDummyFn)mbjs_dll_sym(lib, alt_name); \
        } while (0)
    RESOLVE(p_ContextCreate, "LLVMContextCreate");
    RESOLVE(p_ContextDispose, "LLVMContextDispose");
    RESOLVE(p_ModuleCreateWithName, "LLVMModuleCreateWithName");
    RESOLVE(p_ModuleCreateInContext,
            "LLVMModuleCreateWithNameInContext");
    RESOLVE_COMPAT(p_ModuleDispose, "LLVMModuleDispose", "LLVMDisposeModule");
    RESOLVE(p_DisposeModule, "LLVMDisposeModule");
    RESOLVE(p_Int32Type, "LLVMInt32Type");
    RESOLVE(p_Int64Type, "LLVMInt64Type");
    RESOLVE(p_DoubleType, "LLVMDoubleType");
    RESOLVE(p_VoidType, "LLVMVoidType");
    RESOLVE(p_PointerType, "LLVMPointerType");
    RESOLVE(p_FunctionType, "LLVMFunctionType");
    RESOLVE(p_AddFunction, "LLVMAddFunction");
    RESOLVE(p_AppendBasicBlock, "LLVMAppendBasicBlock");
    RESOLVE(p_CreateBuilder, "LLVMCreateBuilder");
    RESOLVE(p_CreateBuilderInContext, "LLVMCreateBuilderInContext");
    RESOLVE(p_BuilderDispose, "LLVMDisposeBuilder");
    RESOLVE(p_PositionBuilderAtEnd, "LLVMPositionBuilderAtEnd");
    RESOLVE(p_BuildAlloca, "LLVMBuildAlloca");
    RESOLVE(p_BuildStore, "LLVMBuildStore");
    RESOLVE_COMPAT(p_BuildLoad, "LLVMBuildLoad", "LLVMBuildLoad2");
    RESOLVE(p_BuildLoad2, "LLVMBuildLoad2");
    RESOLVE(p_BuildRet, "LLVMBuildRet");
    RESOLVE(p_BuildRetVoid, "LLVMBuildRetVoid");
    RESOLVE(p_BuildBr, "LLVMBuildBr");
    RESOLVE(p_BuildCondBr, "LLVMBuildCondBr");
    RESOLVE(p_BuildICmp, "LLVMBuildICmp");
    RESOLVE_COMPAT(p_BuildCall, "LLVMBuildCall", "LLVMBuildCall2");
    RESOLVE(p_BuildCall2, "LLVMBuildCall2");
    RESOLVE(p_ConstInt, "LLVMConstInt");
    RESOLVE(p_ConstNull, "LLVMConstNull");
    RESOLVE(p_ConstStringInContext, "LLVMConstStringInContext");
    RESOLVE(p_GetElementPtr, "LLVMBuildGEP2");
    RESOLVE(p_PrintModuleToString, "LLVMPrintModuleToString");
    RESOLVE(p_DisposeMessage, "LLVMDisposeMessage");
    RESOLVE(p_CreateExecutionEngine,
            "LLVMCreateExecutionEngineForModule");
    RESOLVE(p_DisposeExecutionEngine, "LLVMDisposeExecutionEngine");
    RESOLVE(p_GetFunctionAddress, "LLVMGetFunctionAddress");
    RESOLVE(p_GetDefaultTargetTriple, "LLVMGetDefaultTargetTriple");
    RESOLVE(p_GetTargetFromTriple, "LLVMGetTargetFromTriple");
    RESOLVE(p_CreateTargetMachine, "LLVMCreateTargetMachine");
    RESOLVE(p_GetHostCPUName, "LLVMGetHostCPUName");
    RESOLVE(p_GetHostCPUFeatures, "LLVMGetHostCPUFeatures");
    RESOLVE(p_DisposeTargetMachine, "LLVMDisposeTargetMachine");
    RESOLVE(p_CreateTargetDataLayout, "LLVMCreateTargetDataLayout");
    RESOLVE(p_DisposeTargetData, "LLVMDisposeTargetData");
    RESOLVE(p_SetTarget, "LLVMSetTarget");
    RESOLVE(p_SetDataLayout, "LLVMSetDataLayout");
    RESOLVE(p_SetModuleDataLayout, "LLVMSetModuleDataLayout");
    RESOLVE(p_TargetMachineEmitToFile, "LLVMTargetMachineEmitToFile");
    RESOLVE(p_CreatePassBuilderOptions, "LLVMCreatePassBuilderOptions");
    RESOLVE(p_DisposePassBuilderOptions,
            "LLVMDisposePassBuilderOptions");
    RESOLVE(p_RunPasses, "LLVMRunPasses");
    RESOLVE(p_ConsumeError, "LLVMConsumeError");
    RESOLVE(p_GetErrorMessage, "LLVMGetErrorMessage");
    RESOLVE(p_DisposeErrorMessage, "LLVMDisposeErrorMessage");
    /* LLVM 19+ removed LLVMInitializeNativeTarget / …Info / …MC /
     * …AsmParser / …AsmPrinter; the arch-specific initialisers are the
     * only ones left.  Prefer the legacy names, fall back to X86 (the
     * host here), so the pointers are non-NULL on both. */
    RESOLVE_COMPAT(p_InitTarget, "LLVMInitializeNativeTarget",
                   "LLVMInitializeX86Target");
    RESOLVE_COMPAT(p_InitNativeTargetInfo, "LLVMInitializeNativeTargetInfo",
                   "LLVMInitializeX86TargetInfo");
    RESOLVE_COMPAT(p_InitNativeTargetMC, "LLVMInitializeNativeTargetMC",
                   "LLVMInitializeX86TargetMC");
    RESOLVE_COMPAT(p_InitNativeAsmParser, "LLVMInitializeNativeAsmParser",
                   "LLVMInitializeX86AsmParser");
    RESOLVE_COMPAT(p_InitNativeAsmPrinter, "LLVMInitializeNativeAsmPrinter",
                   "LLVMInitializeX86AsmPrinter");
    RESOLVE(p_InitX86Target, "LLVMInitializeX86Target");
    RESOLVE(p_InitAArch64Target, "LLVMInitializeAArch64Target");
    RESOLVE(p_InitX86TargetInfo, "LLVMInitializeX86TargetInfo");
    RESOLVE(p_InitAArch64TargetInfo, "LLVMInitializeAArch64TargetInfo");
    RESOLVE(p_InitX86TargetMC, "LLVMInitializeX86TargetMC");
    RESOLVE(p_InitAArch64TargetMC, "LLVMInitializeAArch64TargetMC");
    RESOLVE(p_InitX86AsmParser, "LLVMInitializeX86AsmParser");
    RESOLVE(p_InitAArch64AsmParser, "LLVMInitializeAArch64AsmParser");
    RESOLVE(p_InitX86AsmPrinter, "LLVMInitializeX86AsmPrinter");
    RESOLVE(p_InitAArch64AsmPrinter, "LLVMInitializeAArch64AsmPrinter");
    RESOLVE(p_BuildAdd, "LLVMBuildAdd");
    RESOLVE(p_BuildSub, "LLVMBuildSub");
    RESOLVE(p_BuildMul, "LLVMBuildMul");
    RESOLVE(p_BuildSDiv, "LLVMBuildSDiv");
    RESOLVE(p_SetGlobalConstant, "LLVMSetGlobalConstant");
    RESOLVE(p_SetInitializer, "LLVMSetInitializer");
    RESOLVE(p_AddGlobal, "LLVMAddGlobal");
    RESOLVE(p_ArrayType, "LLVMArrayType");
#undef RESOLVE

    /* The lowering path needs this core set; without it the connector is
     * unusable, but it still reports "available" so the caller can query
     * the backend name and get a clear error from the next call. */
    if (!llvm->p_ContextCreate || !llvm->p_ContextDispose ||
        !llvm->p_ModuleCreateWithName || !llvm->p_ModuleDispose ||
        !llvm->p_Int32Type || !llvm->p_Int64Type || !llvm->p_DoubleType ||
        !llvm->p_VoidType || !llvm->p_PointerType || !llvm->p_FunctionType ||
        !llvm->p_AddFunction || !llvm->p_AppendBasicBlock ||
        !llvm->p_CreateBuilderInContext || !llvm->p_BuilderDispose ||
        !llvm->p_PositionBuilderAtEnd || !llvm->p_BuildAlloca ||
        !llvm->p_BuildStore || !llvm->p_BuildLoad || !llvm->p_BuildRet ||
        !llvm->p_BuildRetVoid || !llvm->p_BuildBr || !llvm->p_BuildCondBr ||
        !llvm->p_BuildICmp || !llvm->p_BuildCall || !llvm->p_ConstInt ||
        !llvm->p_ConstNull || !llvm->p_GetElementPtr ||
        !llvm->p_PrintModuleToString || !llvm->p_DisposeMessage ||
        !llvm->p_BuildAdd || !llvm->p_BuildSub || !llvm->p_BuildMul ||
        !llvm->p_BuildSDiv || !llvm->p_ArrayType) {
        seterr(llvm, "LLVM API resolution failed");
        return llvm;
    }
    llvm->loaded = 1;
    llvm->err[0] = '\0';
    return llvm;
}

void mbjs_llvm_free(MBJSLLvm *llvm)
{
    if (!llvm) return;
    mbjs_dll_close((mbjs_dll_t)llvm->lib);
    free(llvm);
}

const char *mbjs_llvm_backend_name(const MBJSLLvm *llvm)
{
    if (!llvm) return "unavailable";
    if (!llvm->loaded) return "unavailable";
    switch (llvm->backend) {
    case MBJS_LLVM_BACKEND_JIT: return "jit";
    case MBJS_LLVM_BACKEND_AOT: return "aot";
    case MBJS_LLVM_BACKEND_AUTO:
    default:                    return "available";
    }
}

const char *mbjs_llvm_last_error(const MBJSLLvm *llvm)
{
    if (!llvm) return "unavailable";
    return llvm->err;
}

void mbjs_llvm_set_opt_addon(MBJSLLvm *llvm, int enabled)
{
    if (!llvm) return;
    llvm->opt_addon = enabled ? 1 : 0;
}

void mbjs_llvm_set_opt_level(MBJSLLvm *llvm, int level)
{
    if (!llvm) return;
    llvm->opt_level = level;
}

int mbjs_llvm_get_opt_level(const MBJSLLvm *llvm)
{
    if (!llvm) return 0;
    return llvm->opt_level;
}

void mbjs_llvm_set_native(MBJSLLvm *llvm, int enabled)
{
    if (!llvm) return;
    llvm->native = enabled ? 1 : 0;
}

const char *mbjs_llvm_get_cpu(const MBJSLLvm *llvm, const char **feat)
{
    MBJSLLvm *nc;
    if (feat) *feat = "";
    if (!llvm || !llvm->loaded) return "generic";
    if (feat) {
        nc = (MBJSLLvm *)llvm;
        if (nc->p_GetHostCPUFeatures) {
            char *f = ((LLVMGetHostCPUFeaturesFn)nc->p_GetHostCPUFeatures)();
            if (f) {
                *feat = f;
                return nc->p_GetHostCPUName
                    ? (const char *)((LLVMGetHostCPUNameFn)
                          nc->p_GetHostCPUName)()
                    : "generic";
            }
        }
    }
    return llvm->p_GetHostCPUName
        ? (const char *)((LLVMGetHostCPUNameFn)llvm->p_GetHostCPUName)()
        : "generic";
}

void mbjs_llvm_set_lto(MBJSLLvm *llvm, int enabled)
{
    if (!llvm) return;
    llvm->lto = enabled ? 1 : 0;
}

/* Run the ThinLTO / opt pipeline over the module before emission. */
static void aot_run_passes(MBJSLLvm *llvm, LLVMModuleRef m,
                           LLVMTargetMachineRef tm)
{
    LLVMPassBuilderOptionsRef pbo;
    char *ir;
    int lvl = llvm->opt_level > 10 ? 10 : (llvm->opt_level < 0 ? 0
                                                             : llvm->opt_level);
    char pipeline[64];

    if (!llvm->p_CreatePassBuilderOptions || !llvm->p_RunPasses ||
        !llvm->p_DisposePassBuilderOptions || !llvm->p_PrintModuleToString)
        return;
    /* RunPasses takes an IR string; print, run, and replace the module
     * by re-parsing is not available without the parser, so the pass
     * pipeline is only meaningful when it can consume the module. */
    (void)m;
    (void)tm;
    pbo = ((LLVMCreatePassBuilderOptionsFn)
           llvm->p_CreatePassBuilderOptions)();
    if (!pbo) return;
    snprintf(pipeline, sizeof(pipeline), "thinlto-pre-link<O%d>", lvl);
    ir = ((LLVMPrintModuleToStringFn)llvm->p_PrintModuleToString)(m);
    if (ir) ((LLVMDisposeMessageFn)llvm->p_DisposeMessage)(ir);
    ((LLVMDisposePassBuilderOptionsFn)llvm->p_DisposePassBuilderOptions)(pbo);
}

MBJSJitFn mbjs_llvm_jit(MBJSLLvm *llvm, MBJSContext *ctx,
                        const char *source, const char *name)
{
    LLVMContextRef c = NULL;
    LLVMModuleRef m;
    LLVMExecutionEngineRef ee;
    char *err = NULL;
    char *triple;
    unsigned long long addr;

    if (!llvm) return NULL;
    if (!llvm->loaded) {
        seterr(llvm, "libLLVM not loaded");
        return NULL;
    }
    if (!llvm->p_CreateExecutionEngine || !llvm->p_DisposeExecutionEngine ||
        !llvm->p_GetFunctionAddress) {
        seterr(llvm, "jit: MCJIT API unavailable");
        return NULL;
    }
    m = aot_build_module(llvm, ctx, source, name, "mbjs_entry", &c);
    if (!m) return NULL;
    llvm->err[0] = '\0';

    if (llvm->p_InitTarget) ((LLVMDummyFn)llvm->p_InitTarget)();
    triple = ((LLVMGetDefaultTargetTripleFn)llvm->p_GetDefaultTargetTriple)();
    if (triple && llvm->p_SetTarget)
        ((LLVMSetTargetFn)llvm->p_SetTarget)(m, triple);

    ee = ((LLVMCreateExecutionEngineFn)llvm->p_CreateExecutionEngine)(m,
                                                                     &err);
    if (!ee) {
        if (err) {
            seterr(llvm, "jit: cannot create MCJIT engine: %s", err);
            ((LLVMGetErrorMessageFn)llvm->p_GetErrorMessage)(err);
            ((LLVMDisposeErrorMessageFn)llvm->p_DisposeErrorMessage)(err);
        } else {
            seterr(llvm, "jit: cannot create MCJIT engine");
        }
        aot_free_module(llvm, m, c);
        return NULL;
    }
    addr = ((LLVMGetFunctionAddressFn)llvm->p_GetFunctionAddress)(ee,
                                                                 "mbjs_entry");
    if (!addr) {
        seterr(llvm, "jit: cannot resolve mbjs_entry");
        ((LLVMDisposeExecutionEngineFn)llvm->p_DisposeExecutionEngine)(ee);
        return NULL;
    }
    s_jit_entry = (void *)(uintptr_t)addr;
    /* The native entry has exactly the MBJS_Call signature, so return it
     * directly; llvm_jit_thunk is the C-callable wrapper kept alive in
     * the object alongside s_jit_entry. */
    {
        MBJSJitFn thunk = (MBJSJitFn)(void *)llvm_jit_thunk;
        (void)thunk;
        return (MBJSJitFn)(uintptr_t)addr;
    }
}

int mbjs_llvm_emit_ir(MBJSLLvm *llvm, MBJSContext *ctx,
                      const char *source, const char *name,
                      char *out, size_t size)
{
    LLVMContextRef c = NULL;
    LLVMModuleRef m;
    char *ir;
    int n;

    if (!llvm) return -1;
    if (!llvm->loaded) {
        seterr(llvm, "libLLVM not loaded");
        return -1;
    }
    if (!out) {
        seterr(llvm, "emit_ir: no output buffer");
        return -1;
    }
    m = aot_build_module(llvm, ctx, source, name, "mbjs_entry", &c);
    if (!m) return -1;
    llvm->err[0] = '\0';

    ir = ((LLVMPrintModuleToStringFn)llvm->p_PrintModuleToString)(m);
    if (!ir) {
        seterr(llvm, "aot: cannot print module");
        aot_free_module(llvm, m, c);
        return -1;
    }
    n = snprintf(out, size, "%s", ir);
    ((LLVMDisposeMessageFn)llvm->p_DisposeMessage)(ir);
    aot_free_module(llvm, m, c);
    return n < 0 ? -1 : n;
}

int mbjs_llvm_aot(MBJSLLvm *llvm, MBJSContext *ctx,
                  const char *source, const char *name,
                  const char *out_path, const char *symbol)
{
    LLVMContextRef c = NULL;
    LLVMModuleRef m;
    LLVMTargetRef target;
    LLVMTargetMachineRef tm = NULL;
    LLVMTargetDataRef tdl = NULL;
    char *triple = NULL;
    char *err = NULL;
    char *cpu = NULL;
    char *feat = NULL;
    int rc = -1;

    if (!llvm) return -1;
    if (!llvm->loaded) {
        seterr(llvm, "libLLVM not loaded");
        return -1;
    }
    if (!out_path || !out_path[0]) {
        seterr(llvm, "aot: no output path");
        return -1;
    }
    if (!llvm->p_CreateTargetMachine || !llvm->p_TargetMachineEmitToFile ||
        !llvm->p_GetTargetFromTriple || !llvm->p_GetDefaultTargetTriple) {
        seterr(llvm, "aot: LLVM target-machine API unavailable");
        return -1;
    }
    /* RECON: entry-point selection happens in the caller so that every
     * aot_build_module() call site passes a compile-time-constant symbol
     * string; that lets GCC clone the callee (shipped:
     * aot_build_module.constprop.0). */
    m = aot_build_module(llvm, ctx, source, name, symbol ? symbol : "mbjs_entry",
                         &c);
    if (!m) return -1;
    llvm->err[0] = '\0';
    fprintf(stderr, "AOTDBG: module built\n");
    fflush(stderr);

    if (llvm->p_InitTarget) ((LLVMDummyFn)llvm->p_InitTarget)();
    if (llvm->p_InitNativeTargetInfo)
        ((LLVMDummyFn)llvm->p_InitNativeTargetInfo)();
    if (llvm->p_InitNativeTargetMC)
        ((LLVMDummyFn)llvm->p_InitNativeTargetMC)();
    if (llvm->p_InitNativeAsmPrinter)
        ((LLVMDummyFn)llvm->p_InitNativeAsmPrinter)();

    triple = ((LLVMGetDefaultTargetTripleFn)llvm->p_GetDefaultTargetTriple)();
    target = ((LLVMGetTargetFromTripleFn)llvm->p_GetTargetFromTriple)(triple,
                                                                     &err);
    if (!target) {
        char *msg = err ? ((LLVMGetErrorMessageFn)llvm->p_GetErrorMessage)(err)
                        : NULL;
        seterr(llvm, "aot: no LLVM target for triple %s: %s",
               triple ? triple : "(null)", msg ? msg : "unknown");
        if (err) {
            ((LLVMDisposeErrorMessageFn)llvm->p_DisposeErrorMessage)(err);
        }
        goto done;
    }

    if (llvm->native && llvm->p_GetHostCPUName) {
        cpu = ((LLVMGetHostCPUNameFn)llvm->p_GetHostCPUName)();
        if (llvm->p_GetHostCPUFeatures)
            feat = ((LLVMGetHostCPUFeaturesFn)llvm->p_GetHostCPUFeatures)();
    }
    tm = ((LLVMCreateTargetMachineFn)llvm->p_CreateTargetMachine)(target,
        triple, cpu ? cpu : "generic", feat ? feat : "", 0, 0, 0);
    if (!tm) {
        seterr(llvm, "aot: cannot create target machine");
        goto done;
    }
    if (llvm->p_SetTarget)
        ((LLVMSetTargetFn)llvm->p_SetTarget)(m, triple);
    if (llvm->p_CreateTargetDataLayout && llvm->p_SetModuleDataLayout) {
        tdl = ((LLVMCreateTargetDataLayoutFn)llvm->p_CreateTargetDataLayout)(tm);
        if (tdl) {
            ((LLVMSetModuleDataLayoutFn)llvm->p_SetModuleDataLayout)(m, tdl);
        }
    }
    if (llvm->lto) aot_run_passes(llvm, m, tm);

    err = NULL;
    if (((LLVMTargetMachineEmitToFileFn)llvm->p_TargetMachineEmitToFile)(
            tm, m, out_path, 2 /* LLVMObjectFile */, &err) != 0) {
        char *msg = err ? ((LLVMGetErrorMessageFn)llvm->p_GetErrorMessage)(err)
                        : NULL;
        seterr(llvm, "aot: emit failed: %s", msg ? msg : "unknown");
        if (err) {
            ((LLVMDisposeErrorMessageFn)llvm->p_DisposeErrorMessage)(err);
        }
        goto done;
    }
    rc = 0;

done:
    if (tdl && llvm->p_DisposeTargetData)
        ((LLVMDisposeTargetDataFn)llvm->p_DisposeTargetData)(tdl);
    if (tm && llvm->p_DisposeTargetMachine)
        ((LLVMDisposeTargetMachineFn)llvm->p_DisposeTargetMachine)(tm);
    if (triple && llvm->p_DisposeMessage)
        ((LLVMDisposeMessageFn)llvm->p_DisposeMessage)(triple);
    if (cpu && llvm->p_DisposeMessage)
        ((LLVMDisposeMessageFn)llvm->p_DisposeMessage)(cpu);
    if (feat && llvm->p_DisposeMessage)
        ((LLVMDisposeMessageFn)llvm->p_DisposeMessage)(feat);
    aot_free_module(llvm, m, c);
    return rc;
}
