/**
 * PEÇA @shared/service-title-check — a conferência dos títulos da NFS-e com os valores do fisco (setes-api:IBS.E9.P2).
 * Ficha: `D:\Vault\projetos\setes-api\SUBJECT\FATURAMENTO\ficha-ibs-e9-p2-conferencia-titulos-nfse.md`.
 * O veredito puro (mudança 1), a conferência na leitura (mudança 4) e o ato (mudança 5). A sonda do boot (mudança 0b) mora na
 * porta `@shared/fiscal-voice`, a única que lê o banco fiscal (cerca A3 (b)).
 */
export * from './verdict'
export * from './conference'
export * from './act'
