import { appPortalMount } from "@/lib/app-portal";
import { portalTemplate } from "@/lib/hosts";
import { widgetLoader } from "@/lib/widget-loader";

/**
 * The widget's script tag loads this from the app host (see lib/widget-loader.ts). Past its hour, a browser runs the copy it
 * has for up to a day more and reads the new one behind it, for its next page view: the widget's button doesn't wait for it.
 * A day covers someone who comes back daily, and is no older than the script a tab left open since yesterday runs: this
 * server's panel and answers must keep understanding both.
 */
export function GET() {
  const own = appPortalMount();
  return new Response(widgetLoader(portalTemplate(), own && { slug: own.slug, url: own.origin + own.path }), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
