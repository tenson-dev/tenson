import { useForm } from "@tanstack/react-form";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { FieldDescription, FieldTitle } from "@workspace/ui/components/field";
import { Switch } from "@workspace/ui/components/switch";

import { useApiAction } from "../../lib/api-action";
import { changePasswordFormSchema } from "../../lib/password-form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { PasswordField } from "./password-field";

export function ChangePasswordPanel({ readOnly }: { readOnly: boolean }) {
  const action = useApiAction();
  const disabled = readOnly || action.pending;
  const form = useForm({
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
      revokeOtherSessions: true,
    },
    validators: { onSubmit: changePasswordFormSchema },
    onSubmit: async ({ value }) => {
      const { currentPassword, newPassword, revokeOtherSessions } = value;
      await action.run(
        (api) =>
          api.POST("/api/me/password", {
            body: { currentPassword, newPassword, revokeOtherSessions },
          }),
        {
          fallbackError: "修改密码失败",
          successMessage: "密码已修改",
          invalidateKeys: INVALIDATE_SCOPES.meSessions,
          onSuccess: () => form.reset(),
        },
      );
    },
  });

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>更新登录密码</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <form.Field name="currentPassword">
            {(field) => (
              <PasswordField
                current
                disabled={disabled}
                id="current-password"
                label="当前密码"
                meta={field.state.meta}
                name={field.name}
                onValueChange={field.handleChange}
                value={field.state.value}
              />
            )}
          </form.Field>
          <form.Field name="newPassword">
            {(field) => (
              <PasswordField
                description="至少 8 个字符，包含字母和数字。"
                disabled={disabled}
                id="new-password"
                label="新密码"
                meta={field.state.meta}
                name={field.name}
                onValueChange={field.handleChange}
                value={field.state.value}
              />
            )}
          </form.Field>
          <form.Field name="confirmPassword">
            {(field) => (
              <PasswordField
                disabled={disabled}
                id="confirm-new-password"
                label="确认新密码"
                meta={field.state.meta}
                name={field.name}
                onValueChange={field.handleChange}
                value={field.state.value}
              />
            )}
          </form.Field>
          <form.Field name="revokeOtherSessions">
            {(field) => (
              <div className="flex items-center justify-between gap-4 rounded-xl border bg-muted/30 px-4 py-3">
                <div className="space-y-1">
                  <FieldTitle id="revoke-other-devices-label">同时退出其他设备</FieldTitle>
                  <FieldDescription id="revoke-other-devices-description">
                    当前设备保持登录。
                  </FieldDescription>
                </div>
                <Switch
                  aria-describedby="revoke-other-devices-description"
                  aria-labelledby="revoke-other-devices-label"
                  checked={field.state.value}
                  disabled={disabled}
                  onCheckedChange={field.handleChange}
                />
              </div>
            )}
          </form.Field>
          <Button disabled={disabled} type="submit">
            {action.pending ? "修改中…" : "修改密码"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
