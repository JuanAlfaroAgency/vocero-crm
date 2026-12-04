/**
 * Opciones del plugin `organization` de Better Auth. Fuera de `index.ts` para
 * poder probarlas sin base de datos (`tests/unit/candados-rol.test.ts`).
 *
 * Una instancia = un negocio: la única organización la crea el primer
 * registro (`onUserCreated`, con un insert directo que no pasa por el
 * plugin). Nadie más crea otra desde la API pública
 * (`POST /api/auth/organization/create`).
 */
export const organizationOptions = {
  creatorRole: "owner",
  allowUserToCreateOrganization: false,
} as const;
