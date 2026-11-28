import { prepareHome } from './home-migration'

try {
  await prepareHome()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
