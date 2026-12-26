import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

it.each(["static", "render function"])(
  "renders one decorative indicator with %s children",
  (mode) => {
    const tabs = (
      <>
        <TabsTrigger value="overview">Overview</TabsTrigger>
        <TabsTrigger value="preferences">Preferences</TabsTrigger>
      </>
    );
    const html = renderToStaticMarkup(
      <Tabs defaultValue="overview">
        <TabsList aria-label="Settings" variant="line">
          {mode === "static" ? tabs : () => tabs}
        </TabsList>
        <TabsContent value="overview">Overview settings</TabsContent>
        <TabsContent value="preferences">Preferences settings</TabsContent>
      </Tabs>,
    );

    const indicators = html.match(/<[^>]+data-slot="tabs-indicator"[^>]*>/g);
    expect(indicators).toHaveLength(1);
    expect(indicators?.[0]).toContain('aria-hidden="true"');
    expect(indicators?.[0]).not.toMatch(/\sdata-visible[=\s>]/);
    expect(html).toMatch(
      /<button[^>]*aria-selected="true"[^>]*>Overview<span[^>]*data-slot="tabs-indicator"[^>]*><\/span><\/button>/,
    );
    expect(html).toMatch(/<button[^>]*aria-selected="false"[^>]*>Preferences<\/button>/);
  },
);
