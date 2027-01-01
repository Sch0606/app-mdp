const logo = document.querySelector('link[rel="icon"]').href

export function PortalBrand() {
  return <img className="portal-brand" src={logo} alt="Clave" width="32" height="32" />
}
