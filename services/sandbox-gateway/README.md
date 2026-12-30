# Sandbox gateway

Run the following from `services/sandbox-gateway/` after installing repository dependencies. The gateway uses Node.js 24 and the Docker CLI. Only the tests load the Agent client.

```sh
node --import tsx --test *.test.ts
pnpm exec tsc -p tsconfig.json
```

To include the Docker contract test, build the runner on the local daemon first.

```sh
docker build -f Dockerfile.runner -t tenson-sandbox-runner:local .
SANDBOX_DOCKER_CONTRACT_TEST=1 node --import tsx --test contract.test.ts
```

For deployment, follow the [container gateway setup](https://tenson.dev/en-US/docs/ai-agent/metering-and-sandbox#enable-the-code-sandbox). The gateway accepts up to four concurrent requests and 48 MiB of JSON per request. A job receives a read-only workspace. Its `outputs/` directory shares the size-limited `/tmp` filesystem with temporary files. Only the runner image contains the script launcher.
