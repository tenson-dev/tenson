// @vitest-environment happy-dom
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it.each(["horizontal", "vertical"] as const)(
  "keeps the %s line indicator on the controlled selection until the new value is committed",
  (orientation) => {
    const onValueChange = vi.fn();
    const tabs = (value: string) => (
      <Tabs orientation={orientation} value={value} onValueChange={onValueChange}>
        <TabsList aria-label="Settings" variant="line">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="preferences">{() => "Preferences"}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">Overview settings</TabsContent>
        <TabsContent value="preferences">Preferences settings</TabsContent>
      </Tabs>
    );
    const { rerender } = render(tabs("overview"));
    function expectSelection(name: string) {
      const selected = screen.getByRole("tab", { name, selected: true });
      const indicators = screen
        .getByRole("tablist")
        .querySelectorAll('[data-slot="tabs-indicator"]');
      expect(indicators).toHaveLength(1);
      expect(indicators[0]?.closest('[role="tab"]')).toBe(selected);
      expect(screen.getByRole("tabpanel", { name }).textContent).toBe(name + " settings");
    }

    fireEvent.click(screen.getByRole("tab", { name: "Preferences" }));
    expect(onValueChange).toHaveBeenCalledWith("preferences", expect.anything());
    expectSelection("Overview");
    rerender(tabs("preferences"));
    expectSelection("Preferences");
    rerender(tabs("overview"));
    expectSelection("Overview");
  },
);
