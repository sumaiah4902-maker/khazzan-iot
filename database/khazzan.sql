/* =====================================================================
   Khazzan - building water tanks (IoT coursework)
   Azure SQL Database: sqldb-khazzan
   Run this whole script in the Azure portal Query editor.
   It can be re-run: it drops and recreates the tables.
   ===================================================================== */

IF OBJECT_ID('dbo.Commands', 'U')         IS NOT NULL DROP TABLE dbo.Commands;
IF OBJECT_ID('dbo.Alerts', 'U')           IS NOT NULL DROP TABLE dbo.Alerts;
IF OBJECT_ID('dbo.RejectedMessages', 'U') IS NOT NULL DROP TABLE dbo.RejectedMessages;
IF OBJECT_ID('dbo.Readings', 'U')         IS NOT NULL DROP TABLE dbo.Readings;

/* ---- 1. Every valid reading from both devices ---- */
CREATE TABLE dbo.Readings (
    ReadingId      BIGINT IDENTITY(1,1) PRIMARY KEY,
    DeviceId       NVARCHAR(50)  NOT NULL,
    DeviceType     NVARCHAR(20)  NOT NULL CHECK (DeviceType IN ('roofTank', 'groundTank')),
    Seq            INT           NOT NULL,
    DeviceTs       DATETIME2(0)  NOT NULL,                 -- time stamped by the device (UTC)
    LevelPct       DECIMAL(5,1)  NOT NULL CHECK (LevelPct BETWEEN 0 AND 100),
    VolumeL        INT           NOT NULL CHECK (VolumeL >= 0),
    UsageLpm       DECIMAL(6,1)  NULL,                     -- roof tank only
    PumpState      NVARCHAR(3)   NULL CHECK (PumpState IN ('on', 'off')),
    CityInflowLpm  DECIMAL(6,1)  NULL,                     -- ground tank only
    MainsPower     BIT           NULL,
    AvgUsageLpm    DECIMAL(6,1)  NULL,                     -- derived: rolling average of the last 6 readings
    HoursLeft      DECIMAL(6,1)  NULL,                     -- derived: roof volume / average usage
    ReceivedAt     DATETIME2(0)  NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE INDEX IX_Readings_Device_Time ON dbo.Readings (DeviceId, ReadingId DESC);

/* ---- 2. Messages that failed validation (kept for the test evidence) ---- */
CREATE TABLE dbo.RejectedMessages (
    RejectedId     BIGINT IDENTITY(1,1) PRIMARY KEY,
    DeviceId       NVARCHAR(50)   NULL,
    Reason         NVARCHAR(300)  NOT NULL,
    RawBody        NVARCHAR(2000) NULL,
    ReceivedAt     DATETIME2(0)   NOT NULL DEFAULT SYSUTCDATETIME()
);

/* ---- 3. Alerts raised by the rules ---- */
CREATE TABLE dbo.Alerts (
    AlertId        BIGINT IDENTITY(1,1) PRIMARY KEY,
    DeviceId       NVARCHAR(50)  NOT NULL,
    AlertType      NVARCHAR(20)  NOT NULL CHECK (AlertType IN ('LOW_LEVEL', 'DRY_RUN', 'OVERFLOW')),
    Message        NVARCHAR(300) NOT NULL,
    LevelPct       DECIMAL(5,1)  NULL,
    AutoAction     NVARCHAR(50)  NULL,                     -- e.g. 'setPump on'
    RaisedAt       DATETIME2(0)  NOT NULL DEFAULT SYSUTCDATETIME(),
    ClearedAt      DATETIME2(0)  NULL                      -- set when the condition ends
);

/* ---- 4. Every cloud-to-device command (from the dashboard or automatic) ---- */
CREATE TABLE dbo.Commands (
    CommandId      BIGINT IDENTITY(1,1) PRIMARY KEY,
    DeviceId       NVARCHAR(50)  NOT NULL,
    MethodName     NVARCHAR(50)  NOT NULL,
    Payload        NVARCHAR(200) NOT NULL,
    Source         NVARCHAR(20)  NOT NULL CHECK (Source IN ('dashboard', 'auto', 'cli')),
    ResultStatus   INT           NULL,                     -- 200 = device confirmed
    ResultBody     NVARCHAR(500) NULL,
    SentAt         DATETIME2(0)  NOT NULL DEFAULT SYSUTCDATETIME()
);

/* ---- check ---- */
SELECT name AS TableName FROM sys.tables ORDER BY name;
