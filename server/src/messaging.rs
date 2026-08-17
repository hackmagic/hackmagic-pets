//! 消息队列：NATS 异步任务（AI 生成任务等）。
//! 配置了 NATS_URL 则用 NATS；否则降级为进程内内存队列（tokio mpsc）。
//! 预留基础设施：接入就绪，待 AI 任务路由消费。
#![allow(dead_code)]

use std::sync::Arc;

use tokio::sync::mpsc;

/// 消息发布器
#[async_trait::async_trait]
pub trait Publisher: Send + Sync {
    async fn publish(&self, subject: &str, payload: &str);
}

/// NATS 实现
pub struct NatsPublisher {
    client: async_nats::Client,
}

#[async_trait::async_trait]
impl Publisher for NatsPublisher {
    async fn publish(&self, subject: &str, payload: &str) {
        let _ = self
            .client
            .publish(subject.to_string(), payload.as_bytes().to_vec().into())
            .await;
    }
}

/// 内存降级实现（通过通道）
pub struct MemoryPublisher {
    tx: mpsc::UnboundedSender<(String, String)>,
}

#[async_trait::async_trait]
impl Publisher for MemoryPublisher {
    async fn publish(&self, subject: &str, payload: &str) {
        let _ = self.tx.send((subject.to_string(), payload.to_string()));
    }
}

/// 消息总线：发布 + 接收
pub struct Messaging {
    publisher: Box<dyn Publisher>,
    rx: mpsc::UnboundedReceiver<(String, String)>,
    pub use_nats: bool,
}

impl Messaging {
    pub async fn connect(nats_url: &str) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        match async_nats::connect(nats_url).await {
            Ok(client) => {
                tracing::info!("messaging connected: NATS");
                // NATS 模式：publisher 用 NATS，rx 通道仅作占位（任务通过 NATS 消费）
                Messaging {
                    publisher: Box::new(NatsPublisher { client }),
                    rx,
                    use_nats: true,
                }
            }
            Err(e) => {
                tracing::warn!("nats unavailable, fallback to memory queue: {e}");
                Messaging {
                    publisher: Box::new(MemoryPublisher { tx }),
                    rx,
                    use_nats: false,
                }
            }
        }
    }

    /// 发布异步任务
    pub async fn publish(&self, subject: &str, payload: &str) {
        self.publisher.publish(subject, payload).await;
    }

    /// 接收任务（内存降级模式用）
    pub async fn recv(&mut self) -> Option<(String, String)> {
        self.rx.recv().await
    }

    /// 拆分为共享发布器（放入 AppState）和消费者
    pub fn split(self) -> (SharedPublisher, TaskConsumer) {
        (
            SharedPublisher {
                publisher: std::sync::Arc::from(self.publisher),
            },
            TaskConsumer { rx: self.rx },
        )
    }
}

/// 共享发布器（AppState 持有，路由使用）
#[derive(Clone)]
pub struct SharedPublisher {
    publisher: std::sync::Arc<dyn Publisher>,
}

impl SharedPublisher {
    pub async fn publish(&self, subject: &str, payload: &str) {
        self.publisher.publish(subject, payload).await;
    }
}

/// 任务消费者（后台 worker 使用）
pub struct TaskConsumer {
    rx: mpsc::UnboundedReceiver<(String, String)>,
}

impl TaskConsumer {
    pub async fn recv(&mut self) -> Option<(String, String)> {
        self.rx.recv().await
    }
}

/// 空占位（避免未使用警告）
#[allow(dead_code)]
pub fn _keep_arc<T>(_x: Arc<T>) {}
