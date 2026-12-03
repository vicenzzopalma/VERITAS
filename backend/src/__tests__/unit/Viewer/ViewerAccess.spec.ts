import { isViewerAllowedRequest } from "../../../helpers/viewerAccess";
import { isViewerProfile, VIEWER_PROFILE } from "../../../services/WhatsappService/WhatsappAccessPolicy";

describe("Perfil Apenas visualização (viewer)", () => {
  it("reconhece o perfil", () => {
    expect(VIEWER_PROFILE).toBe("viewer");
    expect(isViewerProfile("viewer")).toBe(true);
    expect(isViewerProfile(" Viewer ")).toBe(true);
    expect(isViewerProfile("admin_operational")).toBe(false);
    expect(isViewerProfile(undefined)).toBe(false);
  });

  it("só libera o logout", () => {
    expect(isViewerAllowedRequest("DELETE", "/auth/logout")).toBe(true);
    expect(isViewerAllowedRequest("DELETE", "/auth/logout?x=1")).toBe(true);
    expect(isViewerAllowedRequest("GET", "/auth/logout")).toBe(false);
  });

  it.each([
    ["GET", "/whatsapp"],
    ["GET", "/whatsapp/"],
    ["GET", "/whatsapp/crm-chips"],
    ["PUT", "/whatsapp/5"],
    ["POST", "/whatsappsession/5"],
    ["GET", "/users"],
    ["GET", "/users/1"],
    ["PUT", "/users/1"],
    ["GET", "/tickets"],
    ["POST", "/messages/10"],
    ["POST", "/audit/send"],
    ["GET", "/audit/tickets"],
    ["GET", "/settings"],
    ["GET", "/contacts"],
    ["GET", "/queue"],
    ["GET", "/sectors"],
    ["GET", "/dashboard"]
  ])("bloqueia %s %s", (method, url) => {
    expect(isViewerAllowedRequest(method, url)).toBe(false);
  });
});
