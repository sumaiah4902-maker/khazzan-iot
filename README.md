# Khazzan – cloud-connected water tanks for a Benghazi building

IoT coursework (Internet of Things, Libyan International University).
Team: Sumaya Omar Khattab (4902) · Retaj Al-Mesmary (5071)

A building has an **underground tank** filled by the city supply and a **roof tank** filled by an
electric pump. Two simulated devices send telemetry to **Azure IoT Hub**; an **Azure Function**
validates and stores it in **Azure SQL**, raises alerts and switches the pump automatically; a
dashboard on **Azure App Service** shows the tanks and lets the user start or stop the pump.

| Folder | Contents |
|---|---|
| `simulator/` | Python simulator for `roof-tank-01` and `ground-tank-01` |
| `function/` | Azure Function (Node.js 22): IoT Hub trigger, validation, storage, rules, auto command |
| `database/` | `khazzan.sql` – creates the tables in Azure SQL |
| `dashboard/` | Web dashboard (App Service) |

## Run the simulator

1. Python 3.10+ and `pip install -r simulator/requirements.txt`
2. Copy `simulator/.env.example` to `simulator/.env` and paste each device's **Primary connection
   string** from IoT Hub → Devices. `.env` is git-ignored and is **not** part of the submission.
3. `python simulator/khazzan_simulator.py`

Keyboard faults while running: `p` power cut · `h` high usage · `c` city supply cut ·
`t` roof exactly 20 % · `m` malformed message · `o` offline 90 s · `s` state · `q` quit.

Offline test without Azure: `DRY_RUN=1 python simulator/khazzan_simulator.py`

## Function app settings (names only – values live in Azure)

`IOTHUB_EVENTHUB_CONNECTION`, `IOTHUB_EVENTHUB_NAME`, `IOTHUB_SERVICE_CONNECTION`, `KHAZZAN_DB_CONNECTION`

Unit tests for the rules and validation: `cd function && npm install && npm test`
