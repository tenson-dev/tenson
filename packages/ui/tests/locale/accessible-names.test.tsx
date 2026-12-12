import { ConfirmDialog } from "@workspace/ui/blocks/confirm-dialog";
import { DataTable } from "@workspace/ui/blocks/data-table";
import { DateTimePicker } from "@workspace/ui/blocks/datetime-picker";
import { DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { RichTextEditor, RichTextViewer } from "@workspace/ui/blocks/rich-text-editor";
import { Breadcrumb } from "@workspace/ui/components/breadcrumb";
import { Calendar } from "@workspace/ui/components/calendar";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
} from "@workspace/ui/components/carousel";
import { CodeBlockCopyButton } from "@workspace/ui/components/code-block";
import { Command, CommandInput } from "@workspace/ui/components/command";
import { DateInput } from "@workspace/ui/components/date-input";
import { DatePicker } from "@workspace/ui/components/date-picker";
import { Dialog, DialogContent, DialogTitle } from "@workspace/ui/components/dialog";
import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from "@workspace/ui/components/drawer";
import { NumberInput } from "@workspace/ui/components/number-input";
import { Pagination, PaginationPrevious } from "@workspace/ui/components/pagination";
import { PasswordInput } from "@workspace/ui/components/password-input";
import {
  Questionnaire,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireSkip,
  QuestionnaireSubmit,
} from "@workspace/ui/components/questionnaire";
import { Sheet, SheetContent, SheetTitle } from "@workspace/ui/components/sheet";
import { SidebarProvider, SidebarTrigger } from "@workspace/ui/components/sidebar";
import { Spinner } from "@workspace/ui/components/spinner";
import { TimeInput } from "@workspace/ui/components/time-input";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

const localeExamples = [
  {
    locale: "zh-CN",
    calendarPrevious: "上个月",
    chooseDate: "选择日期",
    dateTime: "打开日期时间选择器",
    cancel: "取消",
    pending: "处理中...",
    departmentSearch: "搜索部门名称...",
    editorEmpty: "暂无正文内容",
    editorLoading: "正在加载编辑器",
    loading: "加载中",
    close: "关闭",
    plus: "增大数值",
    password: "显示密码",
    navigation: "分页",
    breadcrumb: "面包屑导航",
    toggle: "切换侧边栏",
    slide: "下一张",
    copy: "复制",
    command: "搜索命令",
    columns: "视图设置",
  },
  {
    locale: "en-US",
    calendarPrevious: "Previous month",
    chooseDate: "Choose date",
    dateTime: "Open date and time picker",
    cancel: "Cancel",
    pending: "Processing...",
    departmentSearch: "Search departments...",
    editorEmpty: "No content yet",
    editorLoading: "Loading editor",
    loading: "Loading",
    close: "Close",
    plus: "Increase value",
    password: "Show password",
    navigation: "Pagination",
    breadcrumb: "Breadcrumb",
    toggle: "Toggle sidebar",
    slide: "Next slide",
    copy: "Copy",
    command: "Search commands",
    columns: "View settings",
  },
  {
    locale: "ja-JP",
    calendarPrevious: "前の月",
    chooseDate: "日付を選択",
    dateTime: "日時選択を開く",
    cancel: "キャンセル",
    pending: "処理中...",
    departmentSearch: "部署を検索...",
    editorEmpty: "本文はありません",
    editorLoading: "エディターを読み込み中",
    loading: "読み込み中",
    close: "閉じる",
    plus: "値を増やす",
    password: "パスワードを表示",
    navigation: "ページナビゲーション",
    breadcrumb: "パンくずリスト",
    toggle: "サイドバーを切り替える",
    slide: "次のスライド",
    copy: "コピー",
    command: "コマンドを検索",
    columns: "表示設定",
  },
] as const;

const noop = () => {};

describe("Design system Locale and accessible names", () => {
  it("marks only the destructive confirmation button with the caller's localized consequence", () => {
    const render = (variant: "default" | "destructive") =>
      renderToStaticMarkup(
        <ConfirmDialog
          open
          locale="ja-JP"
          title="削除しますか？"
          description="削除後は元に戻せません。"
          confirmText="削除する"
          variant={variant}
          onConfirm={noop}
          onOpenChange={noop}
        />,
      );
    const destructive = render("destructive");
    expect(destructive.match(/data-agent-confirm=/g)).toHaveLength(1);
    expect(destructive).toMatch(
      /<button[^>]*data-agent-confirm="削除後は元に戻せません。"[^>]*>削除する<\/button>/,
    );
    expect(render("default")).not.toContain("data-agent-confirm");
  });

  it.each(localeExamples)(
    "renders the $locale document and its controls on the server",
    (example) => {
      const html = renderToStaticMarkup(
        <html lang={example.locale}>
          <body>
            <UiLocaleProvider locale={example.locale}>
              <Calendar defaultMonth="2026-12" />
              <DatePicker defaultValue="2026-12-06" />
              <DateTimePicker />
              <ConfirmDialog open loading onConfirm={noop} onOpenChange={noop} title="Example" />
              <DeptTreeSelect nodes={[]} onChange={noop} value={null} />
              <RichTextViewer content={null} />
              <RichTextEditor />
              <DataTable
                columns={[{ accessorKey: "name" }]}
                data={[{ name: "Sample" }]}
                showViewOptions
              />
              <Dialog open>
                <DialogContent>
                  <DialogTitle>Example</DialogTitle>
                </DialogContent>
              </Dialog>
              <Sheet open>
                <SheetContent>
                  <SheetTitle>Example</SheetTitle>
                </SheetContent>
              </Sheet>
              <Drawer open>
                <DrawerContent>
                  <DrawerTitle>Example</DrawerTitle>
                  <DrawerClose />
                </DrawerContent>
              </Drawer>
              <Spinner />
              <NumberInput />
              <PasswordInput />
              <Pagination>
                <PaginationPrevious href="/previous" />
              </Pagination>
              <Breadcrumb />
              <SidebarProvider>
                <SidebarTrigger />
              </SidebarProvider>
              <Carousel>
                <CarouselNext />
              </Carousel>
              <CodeBlockCopyButton value="const x = 1;" />
              <Command>
                <CommandInput />
              </Command>
            </UiLocaleProvider>
          </body>
        </html>,
      );

      expect(html).toContain(`<html lang="${example.locale}">`);
      for (const label of [
        example.calendarPrevious,
        example.chooseDate,
        example.dateTime,
        example.departmentSearch,
        example.loading,
        example.close,
        example.plus,
        example.password,
        example.navigation,
        example.breadcrumb,
        example.slide,
        example.copy,
        example.command,
      ]) {
        expect(html).toContain(`aria-label="${label}"`);
      }
      for (const label of [
        example.cancel,
        example.pending,
        example.editorEmpty,
        example.editorLoading,
        example.toggle,
        example.columns,
      ]) {
        expect(html).toContain(label);
      }
    },
  );

  it("resolves explicit locale first and applies partial labels without losing the other defaults", () => {
    const html = renderToStaticMarkup(
      <UiLocaleProvider locale="zh-CN">
        <Calendar locale="ja-JP" defaultMonth="2026-12" labels={{ previous: "前の表示期間" }} />
        <ConfirmDialog
          labels={{ pending: "処理を実行しています" }}
          loading
          locale="ja-JP"
          onConfirm={noop}
          onOpenChange={noop}
          open
          title="Example"
        />
        <DeptTreeSelect
          labels={{ empty: "No matching teams" }}
          locale="en-US"
          nodes={[]}
          onChange={noop}
          value={null}
        />
        <RichTextViewer content={null} labels={{ empty: "Write a description first" }} />
        <DateTimePicker locale="ja-Jpan-JP" labels={{ open: "日程を選択" }} />
        <Dialog open>
          <DialogContent labels={{ close: "Dismiss preview" }}>
            <DialogTitle>Example</DialogTitle>
          </DialogContent>
        </Dialog>
      </UiLocaleProvider>,
    );
    expect(html).toContain('aria-label="前の表示期間"');
    expect(html).toContain('aria-label="次の月"');
    expect(html).toContain("処理を実行しています");
    expect(html).toContain("キャンセル");
    expect(html).toContain('aria-label="Search departments..."');
    expect(html).toContain("No matching teams");
    expect(html).toContain("Write a description first");
    expect(html).toContain('aria-label="日程を選択"');
    expect(html).toContain('aria-label="Dismiss preview"');
  });

  it("localizes Carousel and Drawer descendants and preserves custom Carousel render slots", () => {
    const html = renderToStaticMarkup(
      <UiLocaleProvider locale="zh-CN">
        <Carousel locale="ja-JP" aria-label="Gallery" render={<section data-gallery="custom" />}>
          <CarouselContent>
            <CarouselItem render={(props) => <article {...props} data-slide="custom" />}>
              Slide content
            </CarouselItem>
            <CarouselItem locale="en-US">English slide</CarouselItem>
          </CarouselContent>
          <CarouselNext labels={{ next: "続きの画像" }} />
        </Carousel>
        <Drawer locale="ja-JP" open showSwipeHandle>
          <DrawerContent>
            <DrawerTitle>Example</DrawerTitle>
            <DrawerClose />
            <DrawerClose locale="en-US" labels={{ close: "Dismiss" }} />
          </DrawerContent>
        </Drawer>
      </UiLocaleProvider>,
    );
    expect(html).toMatch(
      /<section(?=[^>]*role="region")(?=[^>]*aria-roledescription="カルーセル")(?=[^>]*data-gallery="custom")[^>]*>/,
    );
    expect(html).toMatch(
      /<article(?=[^>]*role="group")(?=[^>]*aria-roledescription="スライド")(?=[^>]*data-slide="custom")[^>]*>/,
    );
    expect(html).toContain("Slide content");
    expect(html).toContain('aria-roledescription="Slide"');
    expect(html).toContain('aria-label="続きの画像"');
    expect(html).toContain('aria-label="閉じる"');
    expect(html).toContain('aria-label="サイズを変更"');
    expect(html).toContain('aria-label="Dismiss"');
  });

  it.each([
    ["zh-CN", "上一步", "跳过", "下一步", "提交"],
    ["en-US", "Previous", "Skip", "Next", "Submit"],
    ["ja-JP", "前へ", "スキップ", "次へ", "送信"],
  ])(
    "localizes the questionnaire's %s controls and preserves overrides",
    (locale, previous, skip, next, submit) => {
      const controls = renderToStaticMarkup(
        <UiLocaleProvider locale={locale}>
          <Questionnaire
            defaultItem="second"
            items={[{ name: "first" }, { name: "second" }, { name: "third" }]}
          >
            <QuestionnairePrevious />
            <QuestionnaireSkip />
            <QuestionnaireNext />
            <QuestionnaireNext labels={{ next: "Custom action" }} />
          </Questionnaire>
          <Questionnaire defaultItem="last" items={[{ name: "last" }]}>
            <QuestionnaireSubmit />
            <QuestionnaireSubmit>Explicit content</QuestionnaireSubmit>
          </Questionnaire>
        </UiLocaleProvider>,
      );
      for (const label of [previous, skip, next, submit, "Custom action", "Explicit content"]) {
        expect(controls).toContain(`>${label}</button>`);
      }
    },
  );

  it("formats date and time segments for the effective locale with a stable ISO form value", () => {
    const html = renderToStaticMarkup(
      <UiLocaleProvider locale="ja-JP">
        <DateInput locale="en-US" defaultValue="2026-12-06" name="date" />
        <TimeInput defaultValue="14:30" labels={{ minute: "分の値" }} name="time" />
      </UiLocaleProvider>,
    );

    expect(html.indexOf('data-type="month"')).toBeLessThan(html.indexOf('data-type="year"'));
    expect(html).toContain('aria-label="month"');
    expect(html).toContain('aria-label="時"');
    expect(html).toContain('aria-label="分の値"');
    expect(html).toContain('name="date"');
    expect(html).toContain('value="2026-12-06"');
    expect(html).toContain('name="time"');
    expect(html).toContain('value="14:30"');
  });
});
