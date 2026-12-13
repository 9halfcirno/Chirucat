import { ProxyAgent } from "undici";
import type { Dispatcher } from "undici";

/**
 * 代理调度器池
 *
 * undici 的 `ProxyAgent` 自带连接池, 每次请求新建一个会让 keep-alive 连接
 * 全部作废, 因此按代理地址缓存复用。适配器卸载时整体销毁, 不留残余 socket。
 */
export class ProxyPool {
	private agents = new Map<string, ProxyAgent>();

	/** 取代理地址对应的调度器; 空地址返回 undefined(直连) */
	get(proxyUrl: string): Dispatcher | undefined {
		if (!proxyUrl) return undefined;

		let agent = this.agents.get(proxyUrl);
		if (!agent) {
			agent = new ProxyAgent(proxyUrl);
			this.agents.set(proxyUrl, agent);
		}
		return agent;
	}

	/** 销毁全部调度器(适配器卸载时调用) */
	async destroyAll(): Promise<void> {
		const agents = [...this.agents.values()];
		this.agents.clear();
		for (const agent of agents) {
			await agent.close().catch(() => { });
		}
	}
}
