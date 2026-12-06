// Cloudflare Pages Function: GET/HEAD /v/ -> Desk2D YouTube channel
import { onRequest as handleSlugRequest } from './[slug].js';

export function onRequest(context) {
  return handleSlugRequest({
    ...context,
    params: { ...(context?.params || {}), slug: 'channel' },
  });
}
