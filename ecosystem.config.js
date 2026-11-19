module.exports = {
  apps: [
    {
      name: 'saraf',
      script: 'src/server.js',
      cwd: '/opt/saraf',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '600M',
      env: {
        NODE_ENV: 'production'
      },
      error_file: '/var/log/saraf/error.log',
      out_file: '/var/log/saraf/out.log',
      time: true
    }
  ]
};