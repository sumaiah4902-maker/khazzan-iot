"""
Khazzan - water tank and pump simulator for a residential building in Benghazi.

Two simulated devices share one physical model:
  * ground-tank-01  underground tank filled by the city supply; reports mains power
  * roof-tank-01    rooftop tank filled by the pump from the ground tank; reports usage and pump state

The pump can be switched from the cloud with the direct method "setPump" on roof-tank-01.
The device confirms every change through the reported property "pump".

Credentials are read from environment variables (or a local .env file that is NOT submitted):
  ROOF_TANK_CONN_STR, GROUND_TANK_CONN_STR

Keyboard commands while running (type a letter, then Enter):
  p  power cut on/off            h  tap left open (high usage) on/off
  c  city supply cut on/off      t  set roof tank to exactly 20 %
  m  send one malformed message  o  go offline for 90 s, then reconnect
  s  show current state          q  quit
"""

import json
import os
import random
import sys
import threading
import time
from datetime import datetime, timezone

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:  # python-dotenv is optional
    pass

DRY_RUN = os.getenv("DRY_RUN") == "1"          # print messages instead of sending (offline test)
if not DRY_RUN:
    from azure.iot.device import IoTHubDeviceClient, Message, MethodResponse

# ---------------------------------------------------------------- settings
INTERVAL_SEC = int(os.getenv("INTERVAL_SEC", "30"))      # 2 devices x 1 msg / 30 s = 5,760 msg/day
SIM_MIN_PER_TICK = float(os.getenv("SIM_MIN_PER_TICK", "5"))  # time compression: 30 s real = 5 min simulated

ROOF_CAPACITY_L = 2000
GROUND_CAPACITY_L = 10000
PUMP_RATE_LPM = 60          # litres per minute lifted to the roof when running
CITY_INFLOW_LPM = 35        # municipal supply when it is on


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class Building:
    """Physical model of the two tanks, the pump, the city supply and mains power."""

    def __init__(self):
        self.lock = threading.Lock()
        self.roof_l = ROOF_CAPACITY_L * 0.55
        self.ground_l = GROUND_CAPACITY_L * 0.70
        self.pump_cmd = False        # last command received from the cloud
        self.power = True
        self.power_cut_forced = False
        self.tap_open = False        # fault: high usage
        self.city_cut = False        # fault: no municipal water
        self.sim_minutes = 7 * 60    # simulated clock starts at 07:00
        self.usage_lpm = 0.0
        self.inflow_lpm = 0.0

    # -- helpers
    @property
    def pump_running(self):
        return self.pump_cmd and self.power

    def _usage_for_hour(self, h):
        if 6 <= h < 9:
            base = 14      # morning peak
        elif 12 <= h < 15:
            base = 9
        elif 18 <= h < 23:
            base = 12      # evening peak
        elif 0 <= h < 5:
            base = 1.5     # night
        else:
            base = 6
        return max(0.0, random.gauss(base, base * 0.15))

    def _city_on_for_hour(self, h):
        # Benghazi-style schedule: water arrives in two windows a day
        return (5 <= h < 9) or (17 <= h < 20)

    def step(self):
        """Advance the model by SIM_MIN_PER_TICK simulated minutes."""
        with self.lock:
            minutes = SIM_MIN_PER_TICK
            self.sim_minutes = (self.sim_minutes + minutes) % (24 * 60)
            hour = int(self.sim_minutes // 60)

            # mains power: rare random cuts unless forced from the keyboard
            if self.power_cut_forced:
                self.power = False
            elif not self.power and random.random() < 0.25:
                self.power = True
            elif self.power and random.random() < 0.01:
                self.power = False

            self.usage_lpm = self._usage_for_hour(hour) + (25 if self.tap_open else 0)
            city = self._city_on_for_hour(hour) and not self.city_cut
            self.inflow_lpm = max(0.0, random.gauss(CITY_INFLOW_LPM, 3)) if city else 0.0

            moved = PUMP_RATE_LPM * minutes if self.pump_running else 0.0
            moved = min(moved, self.ground_l)                       # cannot lift water that is not there
            self.ground_l = min(GROUND_CAPACITY_L, self.ground_l + self.inflow_lpm * minutes) - moved
            self.roof_l = self.roof_l + moved - self.usage_lpm * minutes
            self.roof_l = max(0.0, min(ROOF_CAPACITY_L, self.roof_l))
            self.ground_l = max(0.0, self.ground_l)

    def roof_payload(self, seq):
        with self.lock:
            return {
                "deviceId": "roof-tank-01",
                "deviceType": "roofTank",
                "ts": utc_now(),
                "seq": seq,
                "levelPct": round(100 * self.roof_l / ROOF_CAPACITY_L, 1),
                "volumeL": round(self.roof_l),
                "usageLpm": round(self.usage_lpm, 1),
                "pumpState": "on" if self.pump_running else "off",
            }

    def ground_payload(self, seq):
        with self.lock:
            return {
                "deviceId": "ground-tank-01",
                "deviceType": "groundTank",
                "ts": utc_now(),
                "seq": seq,
                "levelPct": round(100 * self.ground_l / GROUND_CAPACITY_L, 1),
                "volumeL": round(self.ground_l),
                "cityInflowLpm": round(self.inflow_lpm, 1),
                "mainsPower": self.power,
            }

    def describe(self):
        with self.lock:
            h, m = divmod(int(self.sim_minutes), 60)
            return (f"sim {h:02d}:{m:02d} | roof {100*self.roof_l/ROOF_CAPACITY_L:5.1f}% | "
                    f"ground {100*self.ground_l/GROUND_CAPACITY_L:5.1f}% | pump cmd={'on' if self.pump_cmd else 'off'} "
                    f"running={'on' if self.pump_running else 'off'} | power={'on' if self.power else 'OFF'} | "
                    f"tap_open={self.tap_open} city_cut={self.city_cut}")


class Device:
    """Wraps one IoT Hub device identity."""

    def __init__(self, name, conn_env):
        self.name = name
        self.seq = 0
        self.client = None
        if not DRY_RUN:
            conn = os.getenv(conn_env)
            if not conn:
                sys.exit(f"Missing {conn_env}. Put it in a .env file next to this script (see .env.example).")
            # websockets=True uses port 443, which works on networks that block MQTT port 8883
            self.client = IoTHubDeviceClient.create_from_connection_string(
                conn, websockets=os.getenv("USE_WEBSOCKETS", "1") == "1")

    def connect(self):
        if self.client:
            self.client.connect()
        print(f"[{self.name}] connected")

    def disconnect(self):
        if self.client:
            self.client.disconnect()
        print(f"[{self.name}] disconnected")

    def send(self, payload, raw=False):
        self.seq += 1
        body = payload if raw else json.dumps(payload)
        if DRY_RUN:
            print(f"[{self.name}] -> {body}")
            return
        msg = Message(body)
        msg.content_type = "application/json"
        msg.content_encoding = "utf-8"
        self.client.send_message(msg)
        print(f"[{self.name}] sent #{self.seq}: {body}")


def main():
    building = Building()
    roof = Device("roof-tank-01", "ROOF_TANK_CONN_STR")
    ground = Device("ground-tank-01", "GROUND_TANK_CONN_STR")
    state = {"offline_until": 0.0, "send_now": threading.Event(), "malformed": False, "stop": False}

    # ---- cloud-to-device: direct method setPump on the roof device
    def method_handler(request):
        if request.name == "setPump":
            wanted = str((request.payload or {}).get("state", "")).lower()
            if wanted not in ("on", "off"):
                resp = MethodResponse.create_from_method_request(request, 400, {"error": "state must be on or off"})
            else:
                with building.lock:
                    building.pump_cmd = wanted == "on"
                    running = building.pump_cmd and building.power
                print(f"*** COMMAND setPump={wanted} received (running={running}) ***")
                # confirm through the device twin reported property
                roof.client.patch_twin_reported_properties(
                    {"pump": {"command": wanted, "running": running, "changedAt": utc_now()}})
                resp = MethodResponse.create_from_method_request(
                    request, 200, {"pump": wanted, "running": running})
                state["send_now"].set()          # send a fresh reading straight away
        else:
            resp = MethodResponse.create_from_method_request(request, 404, {"error": "unknown method"})
        roof.client.send_method_response(resp)

    roof.connect()
    ground.connect()
    if not DRY_RUN:
        roof.client.on_method_request_received = method_handler
        roof.client.patch_twin_reported_properties({"pump": {"command": "off", "running": False,
                                                             "changedAt": utc_now()}})

    # ---- keyboard faults
    def keyboard():
        while not state["stop"]:
            try:
                key = input().strip().lower()
            except EOFError:
                return
            with building.lock:
                if key == "p":
                    building.power_cut_forced = not building.power_cut_forced
                    building.power = not building.power_cut_forced
                    print(f">>> power cut {'ON' if building.power_cut_forced else 'OFF'}")
                elif key == "h":
                    building.tap_open = not building.tap_open
                    print(f">>> high usage {'ON' if building.tap_open else 'OFF'}")
                elif key == "c":
                    building.city_cut = not building.city_cut
                    print(f">>> city supply cut {'ON' if building.city_cut else 'OFF'}")
                elif key == "t":
                    building.roof_l = ROOF_CAPACITY_L * 0.20
                    building.usage_lpm = 0.0
                    print(">>> roof tank set to exactly 20.0 %")
                elif key == "m":
                    state["malformed"] = True
                    print(">>> next message will be malformed")
                elif key == "o":
                    state["offline_until"] = time.time() + 90
                    print(">>> going offline for 90 s")
                elif key == "q":
                    state["stop"] = True
            if key == "s":
                print(building.describe())
            if key in ("t", "m"):
                state["send_now"].set()

    threading.Thread(target=keyboard, daemon=True).start()
    print(__doc__.split("Keyboard commands")[1])

    offline = False
    try:
        while not state["stop"]:
            # offline / reconnect test
            if time.time() < state["offline_until"]:
                if not offline:
                    roof.disconnect(); ground.disconnect(); offline = True
                time.sleep(1)
                continue
            if offline:
                roof.connect(); ground.connect(); offline = False
                if not DRY_RUN:
                    roof.client.on_method_request_received = method_handler

            sent_now = state["send_now"].is_set()
            if not sent_now:
                building.step()
            state["send_now"].clear()

            if state["malformed"]:
                state["malformed"] = False
                # broken JSON with a text level: the cloud must reject this
                roof.send('{"deviceId":"roof-tank-01","deviceType":"roofTank","levelPct":"abc", "seq":', raw=True)
            else:
                roof.send(building.roof_payload(roof.seq + 1))
            ground.send(building.ground_payload(ground.seq + 1))
            print("    " + building.describe())

            state["send_now"].wait(timeout=INTERVAL_SEC)
    except KeyboardInterrupt:
        pass
    finally:
        if not offline:
            roof.disconnect(); ground.disconnect()
        print("Simulator stopped.")


if __name__ == "__main__":
    main()
