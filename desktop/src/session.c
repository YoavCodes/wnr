// Session events for Linux. Watch login1 only for this app's own log-in session.
// Closing the parent's input pipe releases all inhibitors, including on a crash.
#include <gio/gio.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define LOGIN "org.freedesktop.login1"
#define ROOT "/org/freedesktop/login1"
#define MANAGER LOGIN ".Manager"
#define SESSION LOGIN ".Session"
#define PROPS "org.freedesktop.DBus.Properties"
#define GNOME "org.gnome.SessionManager"
#define SAVER "org.freedesktop.ScreenSaver"

static GDBusConnection *system_bus, *desktop_bus;
static GMainLoop *loop;
static gboolean sleeping, locked, paused, gnome;
static guint cookie;

static void event(const char *text) {
    puts(text);
    fflush(stdout);
}

static void update_pause(void) {
    // A resumed machine can still be locked.
    if (paused == (sleeping || locked)) return;
    paused = sleeping || locked;
    event(paused ? "locked" : "unlocked");
}

static void on_signal(GDBusConnection *connection, const char *sender, const char *path,
                      const char *interface, const char *signal, GVariant *args, gpointer data) {
    (void)connection; (void)sender; (void)path; (void)interface; (void)data;
    if (!strcmp(signal, "PropertiesChanged")) {
        const gchar *owner;
        g_autoptr(GVariant) properties = NULL, invalidated = NULL;
        g_variant_get(args, "(&s@a{sv}@as)", &owner, &properties, &invalidated);
        if (!strcmp(owner, SESSION) && g_variant_lookup(properties, "LockedHint", "b", &locked))
            update_pause();
    } else if (!strcmp(signal, "PrepareForSleep")) {
        g_variant_get(args, "(b)", &sleeping);
        update_pause();
    } else if (!strcmp(signal, "PrepareForShutdown")) {
        gboolean stopping;
        g_variant_get(args, "(b)", &stopping);
        if (stopping) event("shutdown");
    }
}

static GVariant *call(GDBusConnection *bus, const gchar *name, const gchar *path,
                      const gchar *interface, const gchar *method,
                      GVariant *args, const gchar *signature) {
    return g_dbus_connection_call_sync(bus, name, path, interface, method, args,
        G_VARIANT_TYPE(signature), G_DBUS_CALL_FLAGS_NO_AUTO_START, 1500, NULL, NULL);
}

static void monitor_session(void) {
    if (!system_bus) return;
    const char *signals[] = {"PrepareForSleep", "PrepareForShutdown"};
    for (int i = 0; i < 2; ++i)
        g_dbus_connection_signal_subscribe(system_bus, LOGIN, MANAGER, signals[i], ROOT,
            NULL, G_DBUS_SIGNAL_FLAGS_NONE, on_signal, NULL, NULL);
    g_autoptr(GVariant) session = call(system_bus, LOGIN, ROOT, MANAGER,
        "GetSessionByPID", g_variant_new("(u)", (guint)getppid()), "(o)");
    if (!session) return;
    const char *path;
    g_variant_get(session, "(&o)", &path);
    g_dbus_connection_signal_subscribe(system_bus, LOGIN, PROPS, "PropertiesChanged", path,
        SESSION, G_DBUS_SIGNAL_FLAGS_NONE, on_signal, NULL, NULL);
    g_autoptr(GVariant) initial = call(system_bus, LOGIN, path, PROPS, "Get",
        g_variant_new("(ss)", SESSION, "LockedHint"), "(v)");
    if (initial) {
        g_autoptr(GVariant) state = NULL;
        g_variant_get(initial, "(v)", &state);
        if (g_variant_is_of_type(state, G_VARIANT_TYPE_BOOLEAN)) locked = g_variant_get_boolean(state);
        update_pause();
    }
}

static void release(void) {
    if (!cookie) return;
    g_autoptr(GVariant) reply = gnome ?
        call(desktop_bus, GNOME, "/org/gnome/SessionManager", GNOME,
             "Uninhibit", g_variant_new("(u)", cookie), "()") :
        call(desktop_bus, SAVER, "/org/freedesktop/ScreenSaver", SAVER,
             "UnInhibit", g_variant_new("(u)", cookie), "()");
    cookie = 0;
}

static void inhibit(gboolean display) {
    if (!desktop_bus) return;
    // GNOME flags 4 = suspend, 8 = idle. The freedesktop fallback inhibits
    // only the display and is used only when the timer is in focus mode.
    g_autoptr(GVariant) reply = call(desktop_bus, GNOME, "/org/gnome/SessionManager", GNOME,
        "Inhibit", g_variant_new("(susu)", "wnr", 0u, "Timer running", display ? 12u : 4u), "(u)");
    gnome = reply != NULL;
    if (!gnome && display)
        reply = call(desktop_bus, SAVER, "/org/freedesktop/ScreenSaver", SAVER,
                     "Inhibit", g_variant_new("(ss)", "wnr", "Focus timer running"), "(u)");
    if (reply) g_variant_get(reply, "(u)", &cookie);
    else event("inhibition-unavailable");
}

static gboolean input(GIOChannel *channel, GIOCondition condition, gpointer data) {
    (void)data;
    g_autofree char *line = NULL;
    if ((condition & (G_IO_ERR | G_IO_HUP)) ||
        g_io_channel_read_line(channel, &line, NULL, NULL, NULL) != G_IO_STATUS_NORMAL) {
        g_main_loop_quit(loop);
        return G_SOURCE_REMOVE;
    }
    release();
    if (!strcmp(line, "display\n")) inhibit(TRUE);
    else if (!strcmp(line, "application\n")) inhibit(FALSE);
    return G_SOURCE_CONTINUE;
}

static gboolean isolated_buses(void) {
    const char *dir = g_getenv("XDG_RUNTIME_DIR");
    if (!dir || g_strcmp0(dir, g_getenv("TMPDIR")) ||
        !g_regex_match_simple("^/tmp/[a-zA-Z0-9_-]+$", dir, 0, 0)) return FALSE;
    g_autofree char *system_path = g_build_filename(dir, "no-system-bus", NULL);
    g_autofree char *session_path = g_build_filename(dir, "no-session", NULL);
    g_autofree char *system = g_strconcat("unix:path=", system_path, NULL);
    g_autofree char *session = g_strconcat("unix:path=", session_path, NULL);
    return !g_strcmp0(system, g_getenv("DBUS_SYSTEM_BUS_ADDRESS")) &&
           !g_strcmp0(session, g_getenv("DBUS_SESSION_BUS_ADDRESS")) &&
           !g_file_test(system_path, G_FILE_TEST_EXISTS | G_FILE_TEST_IS_SYMLINK) &&
           !g_file_test(session_path, G_FILE_TEST_EXISTS | G_FILE_TEST_IS_SYMLINK);
}

int main(void) {
    if (g_getenv("PRIVATE_TEST_DISPLAY") && !isolated_buses()) return 0;
    loop = g_main_loop_new(NULL, FALSE);
    system_bus = g_bus_get_sync(G_BUS_TYPE_SYSTEM, NULL, NULL);
    desktop_bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    if (system_bus) g_dbus_connection_set_exit_on_close(system_bus, FALSE);
    if (desktop_bus) g_dbus_connection_set_exit_on_close(desktop_bus, FALSE);
    monitor_session();
    g_autoptr(GIOChannel) channel = g_io_channel_unix_new(STDIN_FILENO);
    g_io_add_watch(channel, G_IO_IN | G_IO_HUP | G_IO_ERR, input, NULL);
    g_main_loop_run(loop);
    release();
    g_clear_object(&system_bus);
    g_clear_object(&desktop_bus);
    g_main_loop_unref(loop);
    return 0;
}
