/* mbjs-mem.c - portable re-implementation of the mbjs-mem.h arena + ownership handles.
 *
 * The original source was never committed (only Windows .o files survived), so this file
 * is rebuilt from the public contract in mbjs-mem.h for the Linux/aarch64 build.
 *
 * Every arena allocation carries a 16-byte header with its payload size, so realloc and
 * malloc_usable_size work through mbjs_mem_mf(). Frees are no-ops (bump allocator);
 * memory is reclaimed in bulk by reset/destroy.
 */
#include <stdlib.h>
#include <string.h>
#include "mbjs-mem.h"

#define HDR ((size_t)MBJS_MEM_ALIGN)
#define BLOCK_HDR (((sizeof(MBJSMemBlock) + MBJS_MEM_ALIGN - 1) / MBJS_MEM_ALIGN) * MBJS_MEM_ALIGN)

struct MBJSMemHandleNode {
    MBJSMemHandleNode *next;
    void *ptr;
    size_t size;
    const char *owner;
    MBJSMemState state;
};

static size_t align_up(size_t n) { return (n + MBJS_MEM_ALIGN - 1) & ~(size_t)(MBJS_MEM_ALIGN - 1); }
static unsigned char *payload(MBJSMemBlock *b) { return (unsigned char *)b + BLOCK_HDR; }

void mbjs_mem_arena_init(MBJSMemArena *a, size_t block_size)
{
    memset(a, 0, sizeof(*a));
    a->magic = MBJS_MEM_ARENA_MAGIC;
    a->block_size = block_size ? block_size : MBJS_MEM_DEFAULT_BLOCK_SIZE;
}

int mbjs_mem_arena_init_region(MBJSMemArena *a, void *region, size_t size)
{
    MBJSMemBlock *b;
    if (!a || !region || size < BLOCK_HDR + MBJS_MEM_ALIGN)
        return -1;
    memset(a, 0, sizeof(*a));
    a->magic = MBJS_MEM_ARENA_MAGIC;
    a->region = region;
    a->region_size = size;
    a->block_size = size - BLOCK_HDR;
    a->limit = a->block_size;
    b = (MBJSMemBlock *)region;
    b->next = NULL;
    b->size = a->block_size;
    b->used = 0;
    a->head = b;
    a->block_count = 1;
    return 0;
}

static void free_blocks(MBJSMemArena *a)
{
    if (a->region) {
        MBJSMemBlock *b = (MBJSMemBlock *)a->region;
        b->used = 0;
        a->head = b;
        a->block_count = 1;
    } else {
        MBJSMemBlock *b = a->head;
        while (b) {
            MBJSMemBlock *n = b->next;
            free(b);
            b = n;
        }
        a->head = NULL;
        a->block_count = 0;
    }
    a->total = 0;
}

static void free_handles(MBJSMemArena *a)
{
    MBJSMemHandleNode *h = a->handles;
    if (!a->region) {
        while (h) {
            MBJSMemHandleNode *n = h->next;
            free(h);
            h = n;
        }
    }
    a->handles = NULL;
}

void mbjs_mem_arena_destroy(MBJSMemArena *a)
{
    if (!a)
        return;
    free_handles(a);
    free_blocks(a);
    if (!a->region)
        memset(a, 0, sizeof(*a));
}

void mbjs_mem_arena_reset(MBJSMemArena *a)
{
    if (!a)
        return;
    free_handles(a);
    free_blocks(a);
}

static void *bump(MBJSMemArena *a, size_t need)
{
    MBJSMemBlock *b = a->head;
    void *p;
    if (!b || b->size - b->used < need) {
        size_t cap;
        if (a->region)
            return NULL;
        cap = need > a->block_size ? need : a->block_size;
        b = (MBJSMemBlock *)malloc(BLOCK_HDR + cap);
        if (!b)
            return NULL;
        b->size = cap;
        b->used = 0;
        b->next = a->head;
        a->head = b;
        a->block_count++;
    }
    p = payload(b) + b->used;
    b->used += need;
    return p;
}

void *mbjs_mem_arena_alloc(MBJSMemArena *a, size_t size)
{
    size_t need = HDR + align_up(size ? size : 1);
    unsigned char *p;
    if (!a)
        return NULL;
    if (a->limit && a->total + need > a->limit)
        return NULL;
    p = (unsigned char *)bump(a, need);
    if (!p)
        return NULL;
    *(size_t *)p = size;
    a->total += need;
    if (a->total > a->peak)
        a->peak = a->total;
    return p + HDR;
}

void *mbjs_mem_arena_allocz(MBJSMemArena *a, size_t size)
{
    void *p = mbjs_mem_arena_alloc(a, size);
    if (p)
        memset(p, 0, size);
    return p;
}

static size_t alloc_size(const void *ptr) { return ptr ? *(const size_t *)((const unsigned char *)ptr - HDR) : 0; }

void *mbjs_mem_arena_realloc(MBJSMemArena *a, void *ptr, size_t size)
{
    size_t old;
    void *n;
    if (!ptr)
        return mbjs_mem_arena_alloc(a, size);
    old = alloc_size(ptr);
    if (size <= old) {
        *(size_t *)((unsigned char *)ptr - HDR) = size;
        return ptr;
    }
    /* fast path: the most recent allocation of the active block grows in place */
    if (a->head) {
        MBJSMemBlock *b = a->head;
        unsigned char *end = payload(b) + b->used;
        size_t oldspan = align_up(old ? old : 1), newspan = align_up(size);
        if ((unsigned char *)ptr + oldspan == end && b->size - b->used >= newspan - oldspan &&
            (!a->limit || a->total + (newspan - oldspan) <= a->limit)) {
            b->used += newspan - oldspan;
            a->total += newspan - oldspan;
            if (a->total > a->peak)
                a->peak = a->total;
            *(size_t *)((unsigned char *)ptr - HDR) = size;
            return ptr;
        }
    }
    n = mbjs_mem_arena_alloc(a, size);
    if (n)
        memcpy(n, ptr, old);
    return n;
}

void mbjs_mem_arena_free(MBJSMemArena *a, void *ptr) { (void)a; (void)ptr; }
size_t mbjs_mem_arena_used(MBJSMemArena *a) { return a ? a->total : 0; }
size_t mbjs_mem_arena_peak(MBJSMemArena *a) { return a ? a->peak : 0; }
void mbjs_mem_arena_set_limit(MBJSMemArena *a, size_t limit) { if (a) a->limit = limit; }

/* ---------------- ownership handles ---------------- */

MBJSMemHandle mbjs_mem_handle_init(MBJSMemArena *arena, void *ptr, size_t size, const char *owner)
{
    MBJSMemHandle h = MBJS_MEM_HANDLE_NULL;
    MBJSMemHandleNode *n;
    h.ptr = ptr;
    h.size = size;
    h.owner = owner;
    h.state = MBJS_MEM_TAKEN;
    h.magic = MBJS_MEM_HANDLE_MAGIC;
    if (arena) {
        n = arena->region ? (MBJSMemHandleNode *)mbjs_mem_arena_alloc(arena, sizeof(*n))
                          : (MBJSMemHandleNode *)malloc(sizeof(*n));
        if (n) {
            n->ptr = ptr;
            n->size = size;
            n->owner = owner;
            n->state = MBJS_MEM_TAKEN;
            n->next = arena->handles;
            arena->handles = n;
        }
    }
    return h;
}

static MBJSMemHandleNode *find(MBJSMemArena *a, void *ptr, MBJSMemHandleNode ***link)
{
    MBJSMemHandleNode **pp = &a->handles;
    while (*pp) {
        if ((*pp)->ptr == ptr) {
            if (link)
                *link = pp;
            return *pp;
        }
        pp = &(*pp)->next;
    }
    return NULL;
}

MBJSMemHandle mbjs_mem_borrow(MBJSMemHandle h, const char *borrower)
{
    (void)borrower;
    if (h.magic == MBJS_MEM_HANDLE_MAGIC && h.state != MBJS_MEM_FREE)
        h.state = MBJS_MEM_BORROWED;
    return h;
}

MBJSMemHandle mbjs_mem_take(MBJSMemHandle h)
{
    if (h.magic == MBJS_MEM_HANDLE_MAGIC && h.state != MBJS_MEM_FREE)
        h.state = MBJS_MEM_TAKEN;
    return h;
}

static void unlink_handle(MBJSMemArena *arena, MBJSMemHandle *h)
{
    MBJSMemHandleNode **link, *n;
    if (arena && (n = find(arena, h->ptr, &link)) != NULL) {
        *link = n->next;
        if (!arena->region)
            free(n);
    }
    h->ptr = NULL;
    h->size = 0;
    h->state = MBJS_MEM_FREE;
}

void mbjs_mem_release(MBJSMemArena *arena, MBJSMemHandle *h)
{
    if (!h || h->magic != MBJS_MEM_HANDLE_MAGIC || h->state != MBJS_MEM_TAKEN)
        return;
    mbjs_mem_arena_free(arena, h->ptr);
    unlink_handle(arena, h);
}

void mbjs_mem_abandon(MBJSMemArena *arena, MBJSMemHandle *h)
{
    if (!h || h->magic != MBJS_MEM_HANDLE_MAGIC)
        return;
    unlink_handle(arena, h);
}

bool mbjs_mem_handle_valid(MBJSMemHandle h)
{
    return h.magic == MBJS_MEM_HANDLE_MAGIC && h.state != MBJS_MEM_FREE && h.ptr != NULL;
}

MBJSMemAudit mbjs_mem_arena_audit(MBJSMemArena *a)
{
    MBJSMemAudit r = { 0, 0, 0, 0 };
    MBJSMemHandleNode *n;
    for (n = a ? a->handles : NULL; n; n = n->next) {
        r.handles_total++;
        if (n->state == MBJS_MEM_TAKEN)
            r.taken++;
        else if (n->state == MBJS_MEM_BORROWED)
            r.borrowed++;
        r.bytes += n->size;
    }
    return r;
}

/* ---------------- MBJSMallocFunctions over an arena ---------------- */

static void *mf_malloc(void *opaque, size_t size) { return mbjs_mem_arena_alloc((MBJSMemArena *)opaque, size); }
static void *mf_calloc(void *opaque, size_t count, size_t size)
{
    if (size && count > (size_t)-1 / size)
        return NULL;
    return mbjs_mem_arena_allocz((MBJSMemArena *)opaque, count * size);
}
static void mf_free(void *opaque, void *ptr) { mbjs_mem_arena_free((MBJSMemArena *)opaque, ptr); }
static void *mf_realloc(void *opaque, void *ptr, size_t size)
{
    if (size == 0)
        return NULL;
    return mbjs_mem_arena_realloc((MBJSMemArena *)opaque, ptr, size);
}
static size_t mf_usable(const void *ptr) { return alloc_size(ptr); }

static const MBJSMallocFunctions mem_mf = { mf_calloc, mf_malloc, mf_free, mf_realloc, mf_usable };

const MBJSMallocFunctions *mbjs_mem_mf(void) { return &mem_mf; }
