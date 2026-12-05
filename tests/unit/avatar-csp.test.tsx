import { renderToStaticMarkup } from "react-dom/server";
import { Avatar } from "@/components/nexus/ui";

it("renders an avatar image without a framework-generated inline style", () => {
  const markup = renderToStaticMarkup(
    <Avatar initials="AR" name="Aravind Rao" src="/api/media/avatar-1" />,
  );

  expect(markup).toContain('<img src="/api/media/avatar-1"');
  expect(markup).toContain('class="avatar-photo"');
  expect(markup).not.toMatch(/\sstyle=/u);
});
