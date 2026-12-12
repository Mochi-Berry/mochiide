/* msvc_alias.s — MSVC-mangled symbol aliases over the plain-C shims in
 * msvc_shim.c. GAS accepts '?' only inside quoted symbol names, and only as
 * real labels (not .set), so each alias is a tiny jmp trampoline (functions)
 * or a relocatable label (the nothrow tag). This is what lets the MSVC/libc++
 * WebView2LoaderStatic.lib resolve its C++ runtime deps under MinGW, so
 * mochibake ships with NO WebView2Loader.dll. */

    .globl "??2@YAPEAX_K@Z"
"??2@YAPEAX_K@Z":
    jmp mc_op_new

    .globl "??2@YAPEAX_KAEBUnothrow_t@std@@@Z"
"??2@YAPEAX_KAEBUnothrow_t@std@@@Z":
    jmp mc_op_new_nothrow

    .globl "??3@YAXPEAX@Z"
"??3@YAXPEAX@Z":
    jmp mc_op_delete

    .globl "??3@YAXPEAX_K@Z"
"??3@YAXPEAX_K@Z":
    jmp mc_op_delete_sz

    .globl "??_U@YAPEAX_K@Z"
"??_U@YAPEAX_K@Z":
    jmp mc_op_newa

    .globl "??_V@YAXPEAX@Z"
"??_V@YAXPEAX@Z":
    jmp mc_op_deletea

    .globl "?__libcpp_verbose_abort@__Cr@std@@YAXPEBDZZ"
"?__libcpp_verbose_abort@__Cr@std@@YAXPEBDZZ":
    jmp mc_verbose_abort

    /* std::nothrow tag: a 1-byte object under its MSVC-mangled name. */
    .section .data
    .globl "?nothrow@std@@3Unothrow_t@1@B"
"?nothrow@std@@3Unothrow_t@1@B":
    .byte 0
