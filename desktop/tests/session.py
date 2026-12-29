"""Linux helper checks using only a private mock bus. Run after bun run stage."""
import os
import subprocess
import time

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import Gio, GLib

LOGIN = "org.freedesktop.login1"
ROOT = "/org/freedesktop/login1"
SESSION = LOGIN + ".Session"
MANAGER = LOGIN + ".Manager"
PROPS = "org.freedesktop.DBus.Properties"
GNOME = "org.gnome.SessionManager"
PATH = ROOT + "/session/example"


class Login(dbus.service.Object):
    @dbus.service.method(MANAGER, in_signature="u", out_signature="o")
    def GetSessionByPID(self, pid):
        assert pid == os.getpid()
        return PATH

    @dbus.service.signal(MANAGER, signature="b")
    def PrepareForSleep(self, active):
        pass

    @dbus.service.signal(MANAGER, signature="b")
    def PrepareForShutdown(self, active):
        pass


class Session(dbus.service.Object):
    connected = False

    @dbus.service.method(PROPS, in_signature="ss", out_signature="v")
    def Get(self, interface, key):
        assert (interface, key) == (SESSION, "LockedHint")
        self.connected = True
        return dbus.Boolean(False)

    @dbus.service.signal(PROPS, signature="sa{sv}as")
    def PropertiesChanged(self, interface, changes, invalidated):
        pass

    def lock(self, locked):
        self.PropertiesChanged(SESSION, {"LockedHint": dbus.Boolean(locked)}, [])


class Inhibitor(dbus.service.Object):
    masks = []

    @dbus.service.method(GNOME, in_signature="susu", out_signature="u")
    def Inhibit(self, app, xid, reason, flags):
        assert app == "wnr" and xid == 0 and reason
        self.masks.append(int(flags))
        return 77

    @dbus.service.method(GNOME, in_signature="u", out_signature="")
    def Uninhibit(self, cookie):
        assert cookie == 77
        self.masks.append(0)


def wait(done):
    deadline = time.monotonic() + 5
    while not done():
        assert time.monotonic() < deadline, "Timed out waiting for the session helper"
        GLib.MainContext.default().iteration(False)
        time.sleep(.005)


def check(address):
    bus = dbus.bus.BusConnection(address)
    names = [dbus.service.BusName(n, bus, do_not_queue=True) for n in (LOGIN, GNOME)]
    manager = Login(bus, ROOT)
    session = Session(bus, PATH)
    other = Session(bus, ROOT + "/session/unrelated")
    inhibitor = Inhibitor(bus, "/org/gnome/SessionManager")
    # Neither D-Bus connection may inherit an address from the real desktop.
    env = {"HOME": "/nonexistent", "DBUS_SESSION_BUS_ADDRESS": address, "DBUS_SYSTEM_BUS_ADDRESS": address}
    with subprocess.Popen(["out/session"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as helper:
        try:
            wait(lambda: session.connected)
            other.lock(True)
            other.lock(False)
            manager.PrepareForSleep(True)
            session.lock(True)
            manager.PrepareForSleep(False)
            session.lock(False)
            manager.PrepareForShutdown(False)
            manager.PrepareForShutdown(True)
            helper.stdin.write(b"application\ndisplay\nnone\napplication\n")
            helper.stdin.flush()
            wait(lambda: len(inhibitor.masks) >= 5)
            helper.stdin.close()
            wait(lambda: helper.poll() is not None)
            assert helper.returncode == 0
            assert helper.stdout.read().splitlines() == [b"locked", b"unlocked", b"shutdown"]
            assert inhibitor.masks == [4, 0, 12, 0, 4, 0], inhibitor.masks
        finally:
            if helper.poll() is None:
                helper.kill()


if __name__ == "__main__":
    DBusGMainLoop(set_as_default=True)
    private = Gio.TestDBus.new(Gio.TestDBusFlags.NONE)
    private.up()
    try:
        check(private.get_bus_address())
        print("Session filtering, sleep/lock overlap, shutdown and inhibitor cleanup passed on a private bus")
    finally:
        private.down()
