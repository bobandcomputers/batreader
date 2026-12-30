import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../config.js';
import { loadPronunciation } from '../dict/pronunciation.js';

const run = promisify(execFile);

/** Only the local, validated MP3 goes to a player. Never pass book text or a
 * dictionary URL to a subprocess. */
export async function listen(word: string, signal: AbortSignal): Promise<void> {
  const { file } = await loadPronunciation(word, (await loadConfig()).dict, signal);
  const players: [string, string[]][] = [
    ['ffplay', ['-nodisp', '-autoexit', '-loglevel', 'error', '-f', 'mp3', file]],
    ['mpv', ['--no-config', '--no-video', '--really-quiet', file]],
    ['mpg123', ['-q', file]],
  ];
  if (process.platform === 'darwin') players.unshift(['afplay', [file]]);
  if (process.platform === 'win32') players.unshift(['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $player = New-Object -ComObject WMPlayer.OCX
    $player.URL = $env:BATREADER_MP3
    $player.controls.play()
    for ($i = 0; $i -lt 60 -and $player.playState -ne 3; $i++) { Start-Sleep -Milliseconds 50 }
    if ($player.playState -ne 3) { exit 1 }
    while ($player.playState -eq 3) { Start-Sleep -Milliseconds 50 }
    $player.close()
  `]]);
  for (const [command, args] of players) {
    signal.throwIfAborted();
    try {
      await run(command, args, { timeout: 12_000, windowsHide: true, signal, env: { ...process.env, BATREADER_MP3: file } });
      return;
    } catch { /* try the next installed player */ }
  }
  throw new Error('Cannot play audio. Check your output or install ffplay or mpv.');
}
