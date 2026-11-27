const path = require('node:path');

const icon = path.join(__dirname, 'assets', 'codeai');

module.exports = {
  packagerConfig: {
    asar: true,
    icon,
    appBundleId: 'io.codeai.desktop',
    extendInfo: {
      NSMicrophoneUsageDescription: 'CodeAI uses the microphone when you dictate a message.',
    },
    ignore: [/^\/test(?:\/|$)/, /^\/(?:forge\.config\.cjs|codeai\.desktop\.ejs)$/],
  },
  makers: [
    { name: '@electron-forge/maker-zip', platforms: ['darwin', 'linux', 'win32'] },
    {
      name: '@electron-forge/maker-deb',
      config: {
        options: {
          bin: 'CodeAI',
          icon: `${icon}.png`,
          categories: ['Development'],
          desktopTemplate: path.join(__dirname, 'codeai.desktop.ejs'),
        },
      },
    },
    {
      name: '@electron-forge/maker-squirrel',
      config: { name: 'CodeAIDesktop', setupExe: 'CodeAISetup.exe', setupIcon: `${icon}.ico` },
    },
  ],
};
