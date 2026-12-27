$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ScaprinSpooler {
  [StructLayout(LayoutKind.Sequential)]
  struct Job {
    public UInt32 Id;
    public IntPtr Printer, Machine, User, Document, DataType, StatusText;
    public UInt32 Status, Priority, Position, TotalPages, PagesPrinted;
    public UInt16 Year, Month, DayOfWeek, Day, Hour, Minute, Second, Millisecond;
  }

  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool OpenPrinter(string name, out IntPtr printer, IntPtr defaults);
  [DllImport("winspool.drv", EntryPoint = "EnumJobsW", SetLastError = true)]
  static extern bool EnumJobs(IntPtr printer, uint first, uint count, uint level, IntPtr jobs, uint bytes, out uint required, out uint returned);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr printer);

  public static int Read(string name, string document) {
    IntPtr printer;
    if (!OpenPrinter(name, out printer, IntPtr.Zero))
      throw new System.ComponentModel.Win32Exception();
    IntPtr buffer = IntPtr.Zero;
    try {
      uint bytes, returned;
      EnumJobs(printer, 0, 0xffffffff, 1, IntPtr.Zero, 0, out bytes, out returned);
      if (bytes == 0) return 0;
      for (int attempt = 0; attempt < 3 && bytes <= 16 * 1024 * 1024; attempt++) {
        buffer = Marshal.AllocHGlobal((int)bytes);
        if (EnumJobs(printer, 0, 0xffffffff, 1, buffer, bytes, out bytes, out returned)) {
          int size = Marshal.SizeOf(typeof(Job));
          for (int i = 0; i < returned; i++) {
            Job job = (Job)Marshal.PtrToStructure(IntPtr.Add(buffer, i * size), typeof(Job));
            if (Marshal.PtrToStringUni(job.Document) != document) continue;
            // PRINTED or a complete page count. COMPLETE alone means data was sent.
            if ((job.Status & 0x80) != 0 || (job.TotalPages > 0 && job.PagesPrinted >= job.TotalPages)) return 2;
            if ((job.Status & (0x4 | 0x100)) != 0) return 3;
            return 1;
          }
          return 0;
        }
        Marshal.FreeHGlobal(buffer);
        buffer = IntPtr.Zero;
      }
      return 0;
    } finally {
      if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
      ClosePrinter(printer);
    }
  }
}
'@
  $printer = $env:SCAPRIN_MONITOR_PRINTER
  $document = $env:SCAPRIN_MONITOR_DOCUMENT
  $started = Get-Date
  $null = [ScaprinSpooler]::Read($printer, $document)
  [Console]::WriteLine('ready')
  $seen = $false
  $eventCheck = $started
  $missingSince = $null
  while ((Get-Date) -lt $started.AddMinutes(12)) {
    $now = Get-Date
    $state = [ScaprinSpooler]::Read($printer, $document)
    if ($state -eq 2) { [Console]::WriteLine('finished'); exit }
    if ($state -eq 1) { $seen = $true; $missingSince = $null }
    if ($state -eq 0 -or $state -eq 3) {
      if ($seen -and -not $missingSince) { $missingSince = $now }
      if ($now -ge $eventCheck) {
        $eventCheck = $now.AddSeconds(2)
        $finished = Get-WinEvent -FilterHashtable @{
          LogName = 'Microsoft-Windows-PrintService/Operational'
          Id = 307
          StartTime = $started
        } -MaxEvents 150 -ErrorAction SilentlyContinue | Where-Object { $_.Properties[1].Value -eq $document } | Select-Object -First 1
        if ($finished) { [Console]::WriteLine('finished'); exit }
      }
      if (($missingSince -and $now -gt $missingSince.AddSeconds(10)) -or (-not $seen -and $now -gt $started.AddMinutes(2))) { break }
    }
    Start-Sleep -Milliseconds 100
  }
  [Console]::WriteLine('unconfirmed')
} catch {
  [Console]::WriteLine('unconfirmed')
  exit 1
}
