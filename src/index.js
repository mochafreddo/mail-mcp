try {await import('./backend-index.js');}catch{process.stdout.write(JSON.stringify({error:'CONFIG_OR_RUNTIME_REJECTED'})+'\n');process.exitCode=1;}
