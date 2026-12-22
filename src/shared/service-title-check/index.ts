/**
 * PEÇA @shared/service-title-check — a conferência dos títulos da NFS-e com os valores do fisco (setes-api:IBS.E9.P2).
 * Ficha: `D:\Vault\projetos\setes-api\SUBJECT\FATURAMENTO\ficha-ibs-e9-p2-conferencia-titulos-nfse.md`.
 * Hoje só o veredito puro (mudança 1); a leitura pelo núcleo e o ato chegam nas mudanças 4 e 5. A sonda do boot (mudança 0b) mora na
 * porta `@shared/fiscal-voice`, a única que lê o banco fiscal (cerca A3 (b)).
 */
export * from './verdict'
