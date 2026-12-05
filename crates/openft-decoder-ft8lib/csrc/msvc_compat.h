/* Force-included on MSVC only: ft8_lib uses POSIX stpcpy, which MSVC lacks. */
#ifndef OPENFT_MSVC_COMPAT_H
#define OPENFT_MSVC_COMPAT_H
char* stpcpy(char* dst, const char* src);
#endif
