/*
 * niri-pointer — minimal pointer injection for Wayland compositors that
 * expose zwlr_virtual_pointer_manager_v1 (niri does, via Smithay).
 *
 * Usage:
 *   niri-pointer move X Y            absolute move (pixels, extent from --extent/env)
 *   niri-pointer move-rel DX DY      relative move
 *   niri-pointer click [left|right|middle]
 *   niri-pointer click-at X Y [button]
 *   niri-pointer scroll STEPS [--h]
 *   niri-pointer drag X1 Y1 X2 Y2 [button]
 *
 * Options: --extent W H   logical extent of the output (default 2560x1600,
 *                         or NIRI_EXTENT_W / NIRI_EXTENT_H).
 * Build:
 *   gcc -O2 -o niri-pointer niri-pointer.c wlr-virtual-pointer-protocol.c \
 *       $(pkg-config --cflags --libs wayland-client)
 */
#define _GNU_SOURCE
#include <errno.h>
#include <linux/input-event-codes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>

#include "wlr-virtual-pointer-unstable-v1-client-protocol.h"

static struct wl_display *display = NULL;
static struct zwlr_virtual_pointer_manager_v1 *manager = NULL;
static struct wl_seat *seat = NULL;
static struct zwlr_virtual_pointer_v1 *pointer = NULL;
static uint32_t extent_w = 2560, extent_h = 1600;

static uint32_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint32_t)(ts.tv_sec * 1000u + ts.tv_nsec / 1000000u);
}

static void registry_global(void *data, struct wl_registry *registry, uint32_t name,
                            const char *interface, uint32_t version) {
    (void)data;
    if (strcmp(interface, zwlr_virtual_pointer_manager_v1_interface.name) == 0) {
        uint32_t v = version < 2 ? version : 2;
        manager = wl_registry_bind(registry, name, &zwlr_virtual_pointer_manager_v1_interface, v);
    } else if (strcmp(interface, wl_seat_interface.name) == 0 && seat == NULL) {
        seat = wl_registry_bind(registry, name, &wl_seat_interface, 1);
    }
}

static void registry_global_remove(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data; (void)registry; (void)name;
}

static const struct wl_registry_listener registry_listener = {
    .global = registry_global,
    .global_remove = registry_global_remove,
};

static void die(const char *msg) {
    fprintf(stderr, "niri-pointer: %s\n", msg);
    exit(1);
}

static void abs_move(int32_t x, int32_t y) {
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    if ((uint32_t)x >= extent_w) x = (int32_t)extent_w - 1;
    if ((uint32_t)y >= extent_h) y = (int32_t)extent_h - 1;
    zwlr_virtual_pointer_v1_motion_absolute(pointer, now_ms(), (uint32_t)x, (uint32_t)y,
                                            extent_w, extent_h);
    zwlr_virtual_pointer_v1_frame(pointer);
    wl_display_roundtrip(display);
}

static void rel_move(double dx, double dy) {
    zwlr_virtual_pointer_v1_motion(pointer, now_ms(),
                                   wl_fixed_from_double(dx), wl_fixed_from_double(dy));
    zwlr_virtual_pointer_v1_frame(pointer);
    wl_display_roundtrip(display);
}

static uint32_t button_of(const char *name) {
    if (name == NULL || strcmp(name, "left") == 0) return BTN_LEFT;
    if (strcmp(name, "right") == 0) return BTN_RIGHT;
    if (strcmp(name, "middle") == 0) return BTN_MIDDLE;
    fprintf(stderr, "niri-pointer: unknown button '%s'\n", name);
    exit(2);
}

static void click(uint32_t btn) {
    zwlr_virtual_pointer_v1_button(pointer, now_ms(), btn, WL_POINTER_BUTTON_STATE_PRESSED);
    zwlr_virtual_pointer_v1_frame(pointer);
    wl_display_roundtrip(display);
    usleep(15000);
    zwlr_virtual_pointer_v1_button(pointer, now_ms(), btn, WL_POINTER_BUTTON_STATE_RELEASED);
    zwlr_virtual_pointer_v1_frame(pointer);
    wl_display_roundtrip(display);
}

static void scroll(double steps, int horizontal) {
    uint32_t axis = horizontal ? WL_POINTER_AXIS_HORIZONTAL_SCROLL : WL_POINTER_AXIS_VERTICAL_SCROLL;
    int discrete = (int)steps;
    double value = steps * 15.0;
    zwlr_virtual_pointer_v1_axis_source(pointer, WL_POINTER_AXIS_SOURCE_WHEEL);
    zwlr_virtual_pointer_v1_axis_discrete(pointer, now_ms(), axis,
                                          wl_fixed_from_double(value), discrete);
    zwlr_virtual_pointer_v1_axis(pointer, now_ms(), axis, wl_fixed_from_double(value));
    zwlr_virtual_pointer_v1_frame(pointer);
    wl_display_roundtrip(display);
}

int main(int argc, char **argv) {
    display = wl_display_connect(NULL);
    if (display == NULL) die("cannot connect to Wayland display");

    const char *env_w = getenv("NIRI_EXTENT_W");
    const char *env_h = getenv("NIRI_EXTENT_H");
    if (env_w != NULL && atoi(env_w) > 0) extent_w = (uint32_t)atoi(env_w);
    if (env_h != NULL && atoi(env_h) > 0) extent_h = (uint32_t)atoi(env_h);

    /* pull out --extent W H */
    char **args = calloc((size_t)argc + 1, sizeof(char *));
    if (args == NULL) die("out of memory");
    int nargs = 0;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--extent") == 0 && i + 2 < argc) {
            extent_w = (uint32_t)atoi(argv[i + 1]);
            extent_h = (uint32_t)atoi(argv[i + 2]);
            i += 2;
        } else {
            args[nargs++] = argv[i];
        }
    }
    if (nargs == 0) {
        fprintf(stderr, "usage: niri-pointer move X Y | move-rel DX DY | click [left|right|middle] | click-at X Y [button] | scroll STEPS [--h] | drag X1 Y1 X2 Y2 [button]\n");
        return 2;
    }

    struct wl_registry *registry = wl_display_get_registry(display);
    wl_registry_add_listener(registry, &registry_listener, NULL);
    wl_display_roundtrip(display);
    if (manager == NULL) die("compositor does not expose zwlr_virtual_pointer_manager_v1");
    pointer = zwlr_virtual_pointer_manager_v1_create_virtual_pointer(manager, seat);
    if (pointer == NULL) die("cannot create virtual pointer");
    wl_display_roundtrip(display);

    const char *cmd = args[0];
    if (strcmp(cmd, "move") == 0 && nargs >= 3) {
        abs_move(atoi(args[1]), atoi(args[2]));
    } else if (strcmp(cmd, "move-rel") == 0 && nargs >= 3) {
        rel_move(atof(args[1]), atof(args[2]));
    } else if (strcmp(cmd, "click") == 0) {
        click(button_of(nargs >= 2 ? args[1] : NULL));
    } else if (strcmp(cmd, "click-at") == 0 && nargs >= 3) {
        abs_move(atoi(args[1]), atoi(args[2]));
        usleep(20000);
        click(button_of(nargs >= 4 ? args[3] : NULL));
    } else if (strcmp(cmd, "scroll") == 0 && nargs >= 2) {
        int horizontal = 0;
        for (int i = 2; i < nargs; i++) if (strcmp(args[i], "--h") == 0) horizontal = 1;
        scroll(atof(args[1]), horizontal);
    } else if (strcmp(cmd, "drag") == 0 && nargs >= 5) {
        int x1 = atoi(args[1]), y1 = atoi(args[2]);
        int x2 = atoi(args[3]), y2 = atoi(args[4]);
        uint32_t btn = button_of(nargs >= 6 ? args[5] : NULL);
        abs_move(x1, y1);
        usleep(20000);
        zwlr_virtual_pointer_v1_button(pointer, now_ms(), btn, WL_POINTER_BUTTON_STATE_PRESSED);
        zwlr_virtual_pointer_v1_frame(pointer);
        wl_display_roundtrip(display);
        int steps = 12;
        for (int i = 1; i <= steps; i++) {
            usleep(12000);
            abs_move(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
        }
        usleep(15000);
        zwlr_virtual_pointer_v1_button(pointer, now_ms(), btn, WL_POINTER_BUTTON_STATE_RELEASED);
        zwlr_virtual_pointer_v1_frame(pointer);
        wl_display_roundtrip(display);
    } else {
        fprintf(stderr, "niri-pointer: bad arguments\n");
        return 2;
    }

    wl_display_flush(display);
    zwlr_virtual_pointer_v1_destroy(pointer);
    if (seat != NULL) wl_seat_destroy(seat);
    zwlr_virtual_pointer_manager_v1_destroy(manager);
    wl_registry_destroy(registry);
    wl_display_disconnect(display);
    free(args);
    return 0;
}
