import { loadMatchupConfig } from '../../_lib/strength.js'

export async function onRequestGet(context) {
  const config = await loadMatchupConfig(context.env)
  return Response.json(config, {
    headers: {
      'Cache-Control': 'public, max-age=60'
    }
  })
}
