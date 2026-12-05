/* Force-included before every ft8_lib source file. */
#ifndef OPENFT_PRELUDE_H
#define OPENFT_PRELUDE_H

/* ft8_lib logs progress to stderr; a library must stay quiet. */
#define LOG_PRINTF(...) ((void)0)

/* ft8_lib uses POSIX stpcpy, which MSVC lacks (defined in shim.c). */
#ifdef _MSC_VER
char* stpcpy(char* dst, const char* src);
#endif

#endif
