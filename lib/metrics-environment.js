'use strict';

const os = require('node:os');
const { timed, available, unavailable } = require('./metrics-helpers.js');

const collectEnvironment = () => {
  const result = timed(() => ({
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    uvVersion: process.versions.uv || null,
    arch: process.arch,
    platform: process.platform,
    execPath: process.execPath,
    execArgv: [...process.execArgv],
    pid: process.pid,
    ppid: process.ppid,
    cwd: process.cwd(),
    osType: os.type(),
    osRelease: os.release(),
    osEndianness: os.endianness(),
    cpus: os.cpus().map((cpu) => ({
      model: cpu.model,
      speedMhz: cpu.speed,
    })),
    cpuCount: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    loadAverage: os.loadavg(),
    hostname: os.hostname(),
    timezoneOffsetMinutes: new Date().getTimezoneOffset(),
  }));

  if (result.error) {
    return {
      snapshot: unavailable('environment', result.error.message),
      overheadNs: result.overheadNs,
    };
  }
  return {
    snapshot: available('environment', result.value),
    overheadNs: result.overheadNs,
  };
};

const probeNodeExecutable = (executable, args = [], env = {}) =>
  new Promise((resolve, reject) => {
    const { spawn } = require('node:child_process');
    const probeScript = `
      const info = {
        version: process.version,
        versions: {
          node: process.versions.node,
          v8: process.versions.v8,
          uv: process.versions.uv || null,
        },
        arch: process.arch,
        platform: process.platform,
        execPath: process.execPath,
        execArgv: process.execArgv,
      };
      process.stdout.write(JSON.stringify(info));
    `;
    const child = spawn(executable, [...args, '-e', probeScript], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `Failed to probe ${executable} (exit ${code}): ${stderr || stdout}`,
          ),
        );
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(
          new Error(`Invalid probe output from ${executable}: ${err.message}`),
        );
      }
    });
  });

const probeAllNodes = async (nodes) => {
  const probed = [];
  for (const node of nodes) {
    const detected = await probeNodeExecutable(
      node.executable,
      node.args,
      node.env,
    );
    probed.push({
      name: node.name,
      requestedExecutable: node.executable,
      args: node.args,
      env: node.env,
      detected: {
        version: detected.version,
        versions: detected.versions,
        arch: detected.arch,
        platform: detected.platform,
        execPath: detected.execPath,
        execArgv: detected.execArgv,
      },
    });
  }
  return probed;
};

module.exports = {
  collectEnvironment,
  probeNodeExecutable,
  probeAllNodes,
};
